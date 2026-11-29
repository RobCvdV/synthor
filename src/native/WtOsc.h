#pragma once

#include <elem/GraphNode.h>
#include <elem/SingleWriterSingleReaderQueue.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <memory>
#include <mutex>
#include <vector>


namespace elem
{

    // wtosc: band-limited wavetable oscillator — built-in shapes, or uploaded
    // tables (the wave module's sample cycles).
    //
    // Inputs: [0] frequency in Hz (negative runs backwards: through-zero FM),
    //         [1] optional phase offset in cycles (phase modulation / offset),
    //         [2] optional reset: a rising edge (a jump up by more than 0.5 —
    //             a gate or pulse; slow rises don't count, unlike el.syncphasor)
    //             restarts the cycle at phase 0,
    //         [3] optional position 0..1 across an uploaded table's frames
    //             (neighbouring frames are crossfaded).
    // Props:  shape (int, see WtShape — the order is the contract with
    //         src/engine/wavetableShapes.ts); bandlimit (bool, default true —
    //         false plays the exact shape, for LFOs); or path (a shared
    //         resource of uploaded tables, one per audio channel).
    //
    // Levels: level L is alias-free while 2^L ≥ 1024·|inc| and holds up to
    // 512 >> L harmonics — except level 0, which shares level 1's 256 (the
    // extra octave only exists below ~43 Hz, where it is inaudible). Each
    // table holds 4 samples per cycle of its top harmonic (at least 64), plus a
    // guard sample (= the first). Levels with the same content share one table.
    //
    // Uploaded tables (src/engine/wavetableMips.ts builds them) are one float
    // array: [2 (version), frames, NUM_LEVELS, size per level…, offset per
    // level…, frame stride], then the frames, each `stride` floats holding its
    // tables at the offsets.
    //
    // Built-in shapes are defined once in the time domain, analysed and
    // resynthesized the same way. Playback crossfades the two levels around
    // the current pitch, both of which stay below Nyquist, so nothing aliases.
    // Banks are built lazily, once per shape per process, and shared by every
    // node.
    namespace wt
    {
        constexpr int RAW_SIZE = 2048;
        constexpr int MAX_HARMONICS = 256;
        constexpr int NUM_LEVELS = 10;

        /** Harmonics level L holds: 512 >> L, level 0 sharing level 1's. */
        constexpr int levelHarmonics(int level) { return std::min(MAX_HARMONICS, 512 >> level); }
        constexpr int levelSize(int harmonics) { return std::max(64, 4 * harmonics); }

        enum WtShape {
            Sine = 0, Saw, Square, Triangle, Pulse25, Pulse12, HalfSine, AbsSine,
            Organ, Trapezoid, SyncSaw, Stairs, SoftSaw, Hollow, SharkFin, DoubleSaw,
            NumShapes
        };

        // Level RAW_LEVEL is the shape itself, unfiltered (for LFOs, where the
        // band-limited edges would ring).
        constexpr int RAW_LEVEL = NUM_LEVELS;

        /** Where a node reads its tables: one flat float array of frames, each
         *  holding its levels' tables at `offsets` (see the layout above). */
        struct TableView {
            float const* data = nullptr;
            int frames = 0;
            int frameStride = 0;
            int rawLevel = -1; // the unfiltered level, built-in shapes only
            std::array<int, NUM_LEVELS + 1> sizes {};
            std::array<int, NUM_LEVELS + 1> offsets {};
        };

        struct Bank {
            std::vector<float> data;
            TableView view;
        };

        inline double frac(double x) { return x - std::floor(x); }

        inline double shapeAt(int shape, double t)
        {
            constexpr double twoPi = 2.0 * M_PI;
            switch (shape) {
                case Sine: return std::sin(twoPi * t);
                case Saw: return 2.0 * t - 1.0;
                case Square: return t < 0.5 ? 1.0 : -1.0;
                case Triangle: return 1.0 - 4.0 * std::abs(t - 0.5);
                case Pulse25: return t < 0.25 ? 1.0 : -1.0;
                case Pulse12: return t < 0.125 ? 1.0 : -1.0;
                case HalfSine: return std::max(0.0, std::sin(twoPi * t));
                case AbsSine: return std::abs(std::sin(twoPi * t));
                case Organ: {
                    // Drawbar-ish: 16' 8' 5⅓' 4' 2⅔' 2'.
                    static constexpr double h[] = { 1.0, 0.8, 0.6, 0.5, 0.0, 0.35, 0.0, 0.25 };
                    double y = 0;
                    for (int n = 0; n < 8; ++n) y += h[n] * std::sin(twoPi * (n + 1) * t);
                    return y;
                }
                case Trapezoid: return std::clamp(3.0 * (1.0 - 4.0 * std::abs(t - 0.5)), -1.0, 1.0);
                case SyncSaw: return 2.0 * frac(2.5 * t) - 1.0;
                case Stairs: return (std::floor(t * 4.0) / 3.0) * 2.0 - 1.0;
                case SoftSaw: {
                    // Saw with a 1/n^1.6 roll-off: rounder, less buzzy.
                    static auto const gains = [] {
                        std::array<double, 65> g {};
                        for (int n = 1; n <= 64; ++n) g[n] = 1.0 / std::pow(n, 1.6);
                        return g;
                    }();
                    double y = 0;
                    for (int n = 1; n <= 64; ++n) y += std::sin(twoPi * n * t) * gains[n];
                    return y;
                }
                case Hollow: {
                    // Odd harmonics only, the 3rd and 5th pulled back: reedy, clarinet-like.
                    double y = 0;
                    for (int n = 1; n <= 63; n += 2) {
                        double const a = n == 3 ? 0.15 : n == 5 ? 0.3 : 1.0;
                        y += a * std::sin(twoPi * n * t) / n;
                    }
                    return y;
                }
                case SharkFin: return t < 0.5 ? 2.0 * std::sin(M_PI * t) - 1.0 : 1.0 - 4.0 * (t - 0.5);
                case DoubleSaw: return (2.0 * t - 1.0) * 0.6 + (2.0 * frac(2.0 * t) - 1.0) * 0.4;
                default: return 0.0;
            }
        }

        /** In-place iterative radix-2 FFT (size a power of two). `inverse` uses
         *  e^{+i…} and does not scale. */
        inline void fft(std::vector<double>& re, std::vector<double>& im, bool inverse)
        {
            size_t const n = re.size();
            for (size_t i = 1, j = 0; i < n; ++i) {
                size_t bit = n >> 1;
                for (; j & bit; bit >>= 1) j ^= bit;
                j ^= bit;
                if (i < j) { std::swap(re[i], re[j]); std::swap(im[i], im[j]); }
            }
            double const sign = inverse ? 1.0 : -1.0;
            for (size_t len = 2; len <= n; len <<= 1) {
                double const ang = sign * 2.0 * M_PI / double(len);
                double const wr = std::cos(ang), wi = std::sin(ang);
                for (size_t i = 0; i < n; i += len) {
                    double cr = 1.0, ci = 0.0;
                    for (size_t k = 0; k < len / 2; ++k) {
                        size_t const a = i + k, b = a + len / 2;
                        double const tr = re[b] * cr - im[b] * ci;
                        double const ti = re[b] * ci + im[b] * cr;
                        re[b] = re[a] - tr; im[b] = im[a] - ti;
                        re[a] += tr; im[a] += ti;
                        double const nr = cr * wr - ci * wi;
                        ci = cr * wi + ci * wr;
                        cr = nr;
                    }
                }
            }
        }

        inline std::unique_ptr<Bank> buildBank(int shape)
        {
            // Oversample the time-domain shape so the analysis sees its edges sharply.
            constexpr int M = RAW_SIZE * 4;
            std::vector<double> specRe(M), specIm(M, 0.0);
            for (int k = 0; k < M; ++k) specRe[k] = shapeAt(shape, (k + 0.5) / M);
            fft(specRe, specIm, false);
            // Sampled at bin centres: undo the half-sample shift so harmonic n's phase is exact.
            for (int n = 1; n <= MAX_HARMONICS; ++n) {
                double const shift = M_PI * n / M;
                double const c = std::cos(shift), s = std::sin(shift);
                double const r = specRe[n] * c - specIm[n] * s;
                double const i = specRe[n] * s + specIm[n] * c;
                specRe[n] = r;
                specIm[n] = i;
            }

            // One table per distinct harmonic count, each at its own size (an inverse FFT).
            auto bank = std::make_unique<Bank>();
            auto& v = bank->view;
            std::vector<std::vector<double>> tables;
            int lastHarmonics = -1;
            int offset = 0;
            for (int level = 0; level < NUM_LEVELS; ++level) {
                int const h = levelHarmonics(level);
                if (h != lastHarmonics) {
                    int const n = levelSize(h);
                    std::vector<double> yr(n, 0.0), yi(n, 0.0);
                    for (int k = 1; k <= h; ++k) {
                        yr[k] = 2.0 * specRe[k] / M;
                        yi[k] = 2.0 * specIm[k] / M;
                    }
                    fft(yr, yi, true);
                    tables.push_back(std::move(yr));
                    v.sizes[level] = n;
                    v.offsets[level] = offset;
                    offset += n + 1;
                    lastHarmonics = h;
                } else {
                    v.sizes[level] = v.sizes[level - 1];
                    v.offsets[level] = v.offsets[level - 1];
                }
            }

            // Normalize by the richest level, so every level plays at the same gain.
            double peak = 0;
            for (double x : tables[0]) peak = std::max(peak, std::abs(x));
            double const gain = peak > 1e-9 ? 1.0 / peak : 0.0;

            std::vector<double> raw(RAW_SIZE);
            double rawPeak = 0;
            for (int k = 0; k < RAW_SIZE; ++k) {
                raw[k] = shapeAt(shape, double(k) / RAW_SIZE);
                rawPeak = std::max(rawPeak, std::abs(raw[k]));
            }
            v.sizes[RAW_LEVEL] = RAW_SIZE;
            v.offsets[RAW_LEVEL] = offset;
            offset += RAW_SIZE + 1;

            bank->data.resize(size_t(offset));
            for (int level = 0, t = 0; level < NUM_LEVELS; ++level) {
                if (level > 0 && v.offsets[level] == v.offsets[level - 1]) continue;
                auto const& y = tables[size_t(t++)];
                float* dst = bank->data.data() + v.offsets[level];
                for (size_t i = 0; i < y.size(); ++i) dst[i] = float(y[i] * gain);
                dst[y.size()] = dst[0];
            }
            float* dst = bank->data.data() + v.offsets[RAW_LEVEL];
            for (int k = 0; k < RAW_SIZE; ++k) dst[k] = float(rawPeak > 1e-9 ? raw[k] / rawPeak : 0.0);
            dst[RAW_SIZE] = dst[0];

            v.data = bank->data.data();
            v.frames = 1;
            v.frameStride = offset;
            v.rawLevel = RAW_LEVEL;
            return bank;
        }

        /** The shared bank for a shape, built on first use. Never freed. Call
         *  `prebuildBanks` at startup: on the web, properties are applied on the
         *  audio thread, where a build would cost a dropout. */
        inline Bank const* bankFor(int shape)
        {
            static std::array<std::atomic<Bank const*>, NumShapes> banks {};
            static std::mutex buildLock;
            if (shape < 0 || shape >= NumShapes) return nullptr;
            if (auto const* b = banks[shape].load(std::memory_order_acquire)) return b;
            std::lock_guard<std::mutex> guard(buildLock);
            if (auto const* b = banks[shape].load(std::memory_order_acquire)) return b;
            auto const* built = buildBank(shape).release();
            banks[shape].store(built, std::memory_order_release);
            return built;
        }
        /** Builds every built-in shape's bank, before audio runs. */
        inline void prebuildBanks()
        {
            for (int shape = 0; shape < NumShapes; ++shape) bankFor(shape);
        }

        /** Parses an uploaded table set; frames = 0 when the header doesn't fit. */
        inline TableView viewOf(float const* data, size_t length)
        {
            TableView v;
            constexpr size_t header = 4 + 2 * NUM_LEVELS;
            if (length < header || data[0] != 2.0f || int(data[2]) != NUM_LEVELS) return v;
            int const frames = int(data[1]);
            int const stride = int(data[3 + 2 * NUM_LEVELS]);
            if (frames < 1 || stride < 1 || length < header + size_t(stride) * size_t(frames)) return v;
            for (int l = 0; l < NUM_LEVELS; ++l) {
                v.sizes[l] = int(data[3 + l]);
                v.offsets[l] = int(data[3 + NUM_LEVELS + l]);
                if (v.sizes[l] < 2 || v.offsets[l] < 0 || v.offsets[l] + v.sizes[l] + 1 > stride) return v;
            }
            v.data = data + header;
            v.frameStride = stride;
            v.frames = frames;
            return v;
        }

        inline float readLevel(TableView const& v, int frame, int level, double t)
        {
            int const n = v.sizes[level];
            float const* table = v.data + size_t(frame) * size_t(v.frameStride) + size_t(v.offsets[level]);
            double const pos = t * n;
            int const idx = std::min(int(pos), n - 1);
            float const f = float(pos - idx);
            return table[idx] + (table[idx + 1] - table[idx]) * f;
        }
    }

    template <typename FloatType>
    struct WtOscNode : public GraphNode<FloatType> {
        using GraphNode<FloatType>::GraphNode;

        struct Source {
            SharedResourcePtr resource; // keeps uploaded tables alive; null for built-ins
            wt::TableView view;
        };

        int setProperty(std::string const& key, js::Value const& val) override
        {
            if (key == "shape") {
                if (!val.isNumber()) return ReturnCode::InvalidPropertyType();
                // Built here, off the audio callback where the runtime allows it.
                // An unknown shape (a newer song in an older app) plays silence
                // rather than failing the whole render.
                auto const* bank = wt::bankFor(static_cast<int>((js::Number) val));
                sourceQueue.push(Source { nullptr, bank ? bank->view : wt::TableView {} });
            }
            if (key == "bandlimit") {
                if (!val.isBool()) return ReturnCode::InvalidPropertyType();
                raw.store(!static_cast<js::Boolean>(val), std::memory_order_relaxed);
            }
            return GraphNode<FloatType>::setProperty(key, val);
        }

        int setProperty(std::string const& key, js::Value const& val, SharedResourceMap& resources) override
        {
            if (key == "path") {
                if (!val.isString()) return ReturnCode::InvalidPropertyType();
                // A missing resource (pruned before this render) plays silence
                // instead of failing the render; the host uploads it again.
                auto resource = resources.get((js::String) val);
                if (!resource) {
                    sourceQueue.push(Source {});
                } else {
                    auto const data = resource->getChannelData(0);
                    sourceQueue.push(Source { resource, wt::viewOf(data.data(), data.size()) });
                }
            }
            return setProperty(key, val);
        }

        void process (BlockContext<FloatType> const& ctx) override {
            auto** inputData = ctx.inputData;
            auto* out = ctx.outputData[0];
            auto const numSamples = ctx.numSamples;

            while (sourceQueue.size() > 0) {
                sourceQueue.pop(source);
                lastInc = -1e9; // re-pick levels for the new tables
            }
            auto const& v = source.view;

            if (ctx.numInputChannels < 1 || v.frames < 1)
                return (void) std::fill_n(out, numSamples, FloatType(0));

            double const sr = GraphNode<FloatType>::getSampleRate();
            FloatType const* pm = ctx.numInputChannels > 1 ? inputData[1] : nullptr;
            FloatType const* reset = ctx.numInputChannels > 2 ? inputData[2] : nullptr;
            FloatType const* position = ctx.numInputChannels > 3 && v.frames > 1 ? inputData[3] : nullptr;

            bool const unfiltered = raw.load(std::memory_order_relaxed) && v.rawLevel >= 0;
            if (unfiltered) { level = nextLevel = v.rawLevel; mix = 0; lastInc = -1e9; }

            for (size_t i = 0; i < numSamples; ++i) {
                double const inc = double(inputData[0][i]) / sr;
                if (!unfiltered && inc != lastInc) pickLevels(inc);
                if (reset != nullptr) {
                    double const r = double(reset[i]);
                    if (r - lastReset > 0.5) phase = 0.0;
                    lastReset = r;
                }

                double const t = pm == nullptr ? phase : wt::frac(phase + double(pm[i]));
                int frameA = 0, frameB = 0;
                float morph = 0;
                if (position != nullptr) {
                    // Written so NaN lands on frame 0 rather than an undefined index.
                    double const p = double(position[i]);
                    double const at = (p > 0.0 ? std::min(p, 1.0) : 0.0) * (v.frames - 1);
                    frameA = std::min(int(at), v.frames - 1);
                    frameB = std::min(frameA + 1, v.frames - 1);
                    morph = float(at - frameA);
                }

                // Levels sharing one table need no crossfade.
                bool const blend = mix > 0.0f && v.offsets[level] != v.offsets[nextLevel];
                float y = wt::readLevel(v, frameA, level, t);
                if (blend) y += (wt::readLevel(v, frameA, nextLevel, t) - y) * mix;
                if (morph > 0.0f) {
                    float z = wt::readLevel(v, frameB, level, t);
                    if (blend) z += (wt::readLevel(v, frameB, nextLevel, t) - z) * mix;
                    y += (z - y) * morph;
                }
                out[i] = FloatType(y);

                // Deep through-zero FM can step more than a cycle: wrap fully
                // (the branch is almost never taken), and recover from NaN/inf.
                phase += inc;
                if (!(phase >= 0.0 && phase < 1.0)) phase = std::isfinite(phase) ? wt::frac(phase) : 0.0;
            }
        }

    private:
        // Level L is alias-free while 2^L ≥ 1024·|inc|; floor(log2(2048·|inc|))
        // is the richest such level; fade toward the next.
        void pickLevels(double inc)
        {
            lastInc = inc;
            double const x = std::log2(std::max(1e-9, 2048.0 * std::abs(inc)));
            if (x <= 0) { level = 0; nextLevel = 0; mix = 0; return; }
            if (x >= wt::NUM_LEVELS - 1) { level = nextLevel = wt::NUM_LEVELS - 1; mix = 0; return; }
            level = int(x);
            nextLevel = level + 1;
            mix = float(x - level);
        }

        SingleWriterSingleReaderQueue<Source> sourceQueue;
        Source source;
        std::atomic<bool> raw { false };
        double phase = 0;
        double lastInc = -1e9;
        double lastReset = 0;
        int level = 0;
        int nextLevel = 0;
        float mix = 0;
    };

} // namespace elem
