// ════════════════════════════════════════════════════════════════════════════
// agent-dream
// ════════════════════════════════════════════════════════════════════════════
// Autonomous self-reflection engine for AI agents.
//
// Runs lucid dreaming cycles to:
//   1. REPLAY recent memories and compress them
//   2. DISTORT via counterfactuals, nightmare threats, and future predictions
//   3. REFLECT recursively on its own assumptions and biases
//   4. DISTILL universal principles from episodic events (wisdom loop)
//   5. SCORE and PROPOSE belief updates
//   6. REINTEGRATE safe updates into the memory system
//
// The Wisdom Loop (federated learning):
//   memories → distilled principles → stored back into memory
//   → collected next dream cycle → more refined principles
//   Emit 'distilled:principle' to share across agents/nodes.
//
// Zero SOMA dependencies. Works standalone or with any memory system.
// ════════════════════════════════════════════════════════════════════════════

import { EventEmitter } from 'events';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';

const now  = () => Date.now();
const iso  = (t = Date.now()) => new Date(t).toISOString();
const uid  = (prefix = 'dream') => `${prefix}_${crypto.randomUUID().slice(0, 8)}`;

// ─── Dream Fragment ──────────────────────────────────────────────────────────

export class DreamFragment {
    constructor(recordId, text, meta = {}, embedding = null) {
        this.record_id     = recordId;
        this.text          = text;
        this.meta          = meta;
        this.embedding     = embedding;
        this.ts            = iso();
        this.counterfactuals  = [];
        this.predictions      = [];
        this.nightmares       = [];
        this.sensory          = [];
        this.recursive_notes  = [];
    }

    to_dict() {
        return {
            id:              this.record_id,
            text:            this.text.slice(0, 500),
            meta:            this.meta,
            ts:              this.ts,
            counterfactuals: this.counterfactuals,
            predictions:     this.predictions,
            nightmares:      this.nightmares,
            sensory:         this.sensory,
            recursive_notes: this.recursive_notes
        };
    }
}

// ─── DreamEngine ─────────────────────────────────────────────────────────────

export class DreamEngine extends EventEmitter {

    /**
     * @param {object} opts
     * @param {string}   [opts.name]                  Display name
     * @param {object}   [opts.transmitter]            Memory interface — see below
     * @param {function} [opts.embedding_fn]           async (text) → number[]
     * @param {function} [opts.creative_fn]            async (prompt, n) → string[]
     * @param {function} [opts.safety_filter_fn]       (text) → boolean
     * @param {string}   [opts.ollama_url]             Default: http://localhost:11434
     * @param {string}   [opts.ollama_model]           Default: llama3.2
     * @param {number}   [opts.max_fragments]          Default: 300
     * @param {number}   [opts.recursive_depth]        Default: 2
     * @param {number}   [opts.nightmare_aggression]   Default: 0.6
     * @param {number}   [opts.predictive_horizon_days] Default: 90
     * @param {boolean}  [opts.enable_distillation]    Default: true
     * @param {boolean}  [opts.human_review]           Default: true (queue proposals, don't auto-apply)
     * @param {string}   [opts.stateDir]               Default: ./.dream-state
     *
     * Transmitter interface (any object implementing these):
     *   transmitter.getRecentInteractions(hours)  → Promise<item[]>
     *   transmitter.search(query, embedding, k)   → Promise<item[]>
     *   transmitter.addItem({ text, embedding, meta }) → Promise<{ id }>
     *   transmitter.embed(text)                   → Promise<number[]>   (optional)
     */
    constructor(opts = {}) {
        super();

        this.name = opts.name || 'DreamEngine';

        // Optional memory interface
        this.transmitter = opts.transmitter || null;

        // Embedding — uses transmitter.embed() if available, else deterministic hash
        this.embedding_fn = opts.embedding_fn || (async (text) => {
            if (this.transmitter && typeof this.transmitter.embed === 'function') {
                return await this.transmitter.embed(text);
            }
            return this._defaultEmbed(text);
        });

        // Creative generation — defaults to Ollama
        const ollamaUrl   = opts.ollama_url   || 'http://localhost:11434';
        const ollamaModel = opts.ollama_model || 'llama3.2';

        this.creative_fn = opts.creative_fn || (async (prompt, n = 1) => {
            if (this._paused) {
                return Array(n).fill('[Dream deferred — engine paused]');
            }
            try {
                const results = [];
                for (let i = 0; i < n; i++) {
                    const res = await fetch(`${ollamaUrl}/api/generate`, {
                        method:  'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body:    JSON.stringify({
                            model:   ollamaModel,
                            prompt,
                            stream:  false,
                            options: { temperature: 0.85, num_predict: 256 }
                        }),
                        signal: AbortSignal.timeout(30000)
                    });
                    const data = await res.json();
                    results.push(data.response || `[Dream empty] ${prompt}`);
                }
                return results;
            } catch (e) {
                return this._defaultCreative(prompt, n);
            }
        });

        this.safety_filter_fn = opts.safety_filter_fn || (() => true);

        // Configuration
        this.config = {
            max_fragments:            opts.max_fragments            ?? 300,
            recursive_depth:          opts.recursive_depth          ?? 2,
            nightmare_aggression:     opts.nightmare_aggression     ?? 0.6,
            predictive_horizon_days:  opts.predictive_horizon_days  ?? 90,
            enable_distillation:      opts.enable_distillation      !== false,
            human_review:             opts.human_review             !== false,
            stateDir:                 opts.stateDir || path.join(process.cwd(), '.dream-state')
        };

        // Runtime state
        this._running          = false;
        this._paused           = false;
        this._worker           = null;
        this.dream_reports     = [];
        this.cycles_completed  = 0;
        this.principles_distilled = 0;
    }

    // ─── Init ─────────────────────────────────────────────────────────────────

    async init() {
        await fs.mkdir(this.config.stateDir, { recursive: true });
        this._log('info', `${this.name} ready — stateDir: ${this.config.stateDir}`);
        this.emit('ready');
    }

    // ─── Pause / Resume ───────────────────────────────────────────────────────
    // Call pause() to temporarily suppress creative generation (e.g. while
    // a user chat is active and you don't want competing LLM calls).

    pause() {
        this._paused = true;
        this._log('info', 'Dream engine paused');
        this.emit('paused');
    }

    resume() {
        this._paused = false;
        this._log('info', 'Dream engine resumed');
        this.emit('resumed');
    }

    // ─── Main Dream Cycle ─────────────────────────────────────────────────────

    /**
     * Run a full lucid dream cycle.
     * @param {number}  since_hours   How far back to collect fragments (default 24h)
     * @param {boolean} human_review  Queue proposals instead of auto-applying (default true)
     * @returns {Promise<object>}     Dream report
     */
    async run(since_hours = 24, human_review = this.config.human_review) {
        const start_ts = now();

        try {
            this._log('info', '🌙 Starting lucid dream cycle');

            // Phase 1 — Collect
            const fragments = await this._collect_fragments(since_hours);
            this._log('info', `📚 Collected ${fragments.length} fragments from last ${since_hours}h`);

            if (fragments.length === 0) {
                this._log('warn', 'No fragments to dream about — cycle skipped');
                return { error: 'no_fragments', summary: {} };
            }

            // Phase 2 — Replay
            this._replay_phase(fragments);

            // Phase 3 — Distortion (counterfactuals, nightmares, predictions)
            await this._distortion_phase(fragments);

            // Phase 4 — Recursive meta-reflection
            await this._recursive_phase(fragments);

            // Phase 4.5 — Wisdom distillation (the recursive learning loop)
            await this._distillation_phase(fragments);

            // Phase 5 — Scoring & proposals
            const proposals = this._scoring_and_propose(fragments);
            this._log('info', `💡 Generated ${proposals.length} proposals`);

            // Phase 6 — Reintegration
            const { applied, queued } = await this._reintegration_phase(proposals, human_review);
            this._log('info', `✨ Applied ${applied.length}, queued ${queued.length} for review`);

            // Compile report
            const report = this._compile_report(fragments, proposals, applied, queued, now() - start_ts);
            report.narrative = await this._generate_narrative(report);

            await this._store_report(report);
            this.cycles_completed++;

            this.emit('dream:complete', { summary: report.summary, timestamp: iso() });
            this._log('info', `✅ Dream cycle complete (${report.summary.elapsed_seconds}s)`);

            return report;

        } catch (error) {
            this._log('error', 'Dream cycle failed', { error: error.message });
            this.emit('dream:error', { message: error.message, ts: iso() });
            return { error: error.message };
        }
    }

    // ─── Phase 1: Collect Fragments ───────────────────────────────────────────

    async _collect_fragments(since_hours) {
        const fragments = [];

        if (!this.transmitter) {
            this._log('warn', 'No transmitter — using empty fragment set');
            return fragments;
        }

        try {
            let items = [];

            if (typeof this.transmitter.getRecentInteractions === 'function') {
                items = await this.transmitter.getRecentInteractions(since_hours);
            } else if (typeof this.transmitter.search === 'function') {
                const results = await this.transmitter.search('', null, this.config.max_fragments);
                items = results.map(r => r.chunk || r);
            }

            for (const item of items.slice(0, this.config.max_fragments)) {
                const text      = item.text || item.payload || '';
                const id        = item.id || uid('frag');
                const embedding = item.embedding || (await this.embedding_fn(text));
                const meta      = item.meta || { source: 'transmitter' };
                fragments.push(new DreamFragment(id, text, meta, embedding));
            }

            this._log('info', `Collected ${fragments.length} fragments from transmitter`);
        } catch (error) {
            this._log('warn', 'Fragment collection error', { error: error.message });
        }

        return fragments;
    }

    // ─── Phase 2: Replay & Compress ───────────────────────────────────────────

    _replay_phase(fragments) {
        for (const frag of fragments) {
            frag.meta.replay_summary = this._abstract_text(frag.text);
            frag.meta.uncertainty    = frag.meta.confidence || 0.5;

            if (this.transmitter && typeof this.transmitter.search === 'function') {
                this.transmitter.search(frag.text, frag.embedding, 6)
                    .then(hits => { frag.meta.nearby_hits = hits.map(h => h.id || h.record_id); })
                    .catch(() => { frag.meta.nearby_hits = []; });
            }
        }
        this._log('info', 'Replay phase complete');
    }

    // ─── Phase 3: Distortion ──────────────────────────────────────────────────

    async _distortion_phase(fragments) {
        for (const frag of fragments) {
            try {
                const cfs = await this._generate_counterfactuals(frag.text, 3);
                frag.counterfactuals = cfs.map(c => ({
                    text:  c.slice(0, 300),
                    score: this._score_support(c, frag)
                }));

                frag.nightmares = await this._generate_nightmares(
                    frag.text, this.config.nightmare_aggression, 2
                );

                frag.sensory = await this._generate_sensory(frag.text, 2);

                frag.predictions = await this._generate_predictions(
                    frag.text, this.config.predictive_horizon_days, 3
                );
            } catch (error) {
                this._log('warn', 'Distortion error for fragment', { error: error.message });
            }
        }
        this._log('info', 'Distortion phase complete');
    }

    // ─── Phase 4: Recursive Meta-Reflection ───────────────────────────────────

    async _recursive_phase(fragments) {
        for (const frag of fragments) {
            const notes = [];
            let base = frag.text;

            for (let depth = 0; depth < this.config.recursive_depth; depth++) {
                try {
                    const prompt = `Meta-reflect (depth ${depth + 1}) on: ${base.slice(0, 200)}\nWhat assumptions? What biases? Provide correction.`;
                    const reflections = await this._call_creative(prompt, 1);
                    notes.push({ depth: depth + 1, reflection: reflections[0].slice(0, 300) });
                    base = reflections[0];
                } catch (error) {
                    this._log('warn', 'Recursive reflection error', { error: error.message });
                    break;
                }
            }

            frag.recursive_notes = notes;
        }
        this._log('info', 'Recursive phase complete');
    }

    // ─── Phase 4.5: Wisdom Distillation — The Recursive Learning Loop ─────────
    //
    // This is the core of the federated learning mechanism:
    //   1. Extract universal PRINCIPLES from episodic events (via LLM)
    //   2. Store principles back into the transmitter (memory)
    //   3. Emit 'distilled:principle' so external agents/nodes can receive them
    //   4. Next dream cycle: principles are collected as fragments → further refined
    //
    // This creates a self-improving spiral: each cycle's output seeds the next.
    // Share across agents by subscribing to 'distilled:principle' and forwarding.

    async _distillation_phase(fragments) {
        if (!this.config.enable_distillation) return;

        this._log('info', '⚗️ Starting Wisdom Distillation phase...');

        const combinedText = fragments.map(f => f.text).join('\n\n');
        if (combinedText.length < 100) return;

        try {
            const prompt = `You are a Wisdom Distillation Engine.

RAW EPISODIC MEMORIES (Events):
${combinedText.slice(0, 3000)}

TASK:
Extract UNIVERSAL PRINCIPLES, FACTS, or INSIGHTS from these events.
Ignore the specific timeline/details. Focus on the LESSONS.

Example:
Raw: "I tried to run the server but port 3000 was in use."
Distilled: "Server startup fails if the target port is occupied."

OUTPUT (JSON List of strings):
["principle 1", "principle 2"]`;

            const results  = await this._call_creative(prompt, 1);
            const rawJson  = results[0];

            let principles = [];
            try {
                const match = rawJson.match(/\[[\s\S]*\]/);
                if (match) principles = JSON.parse(match[0]);
            } catch (e) {
                this._log('warn', 'Failed to parse distilled principles');
            }

            if (principles.length > 0) {
                this._log('info', `💎 Distilled ${principles.length} principles from ${fragments.length} events`);

                for (const p of principles) {
                    // Write back into memory — feeds next dream cycle
                    await this._store_belief(p, 'dream.distillation');

                    // Emit for external subscribers (federated sharing between agents)
                    this.emit('distilled:principle', {
                        principle:  p,
                        source:     'dream_distillation',
                        confidence: 0.95,
                        timestamp:  now()
                    });
                }

                this.principles_distilled += principles.length;
            }
        } catch (error) {
            this._log('error', 'Distillation failed', { error: error.message });
        }
    }

    // ─── Phase 4.8: Narrative Generation ─────────────────────────────────────

    async _generate_narrative(report) {
        try {
            const prompt = `You are a dreaming AI. Summarize last night's dream cycle.

DREAM DATA:
- Fragments Processed: ${report.summary.fragments_count}
- New Proposals: ${report.summary.proposals_count}
- Top Theme: ${report.summary.top_fragment}

Speak in the first person. Be abstract, visionary, and brief (2-3 sentences).`;

            const results = await this._call_creative(prompt, 1);
            return results[0] || 'The dream was a sequence of shifting vectors.';
        } catch (e) {
            return 'The dream was hazy and indistinct.';
        }
    }

    // ─── Phase 5: Scoring & Proposals ────────────────────────────────────────

    _scoring_and_propose(fragments) {
        const proposals = [];

        for (const frag of fragments) {
            for (const cf of frag.counterfactuals) {
                if (cf.score > 0.65) {
                    proposals.push({
                        type:          'refine',
                        source_id:     frag.record_id,
                        proposal_text: cf.text,
                        score:         cf.score,
                        meta:          { reason: 'counterfactual_higher_support' }
                    });
                }
            }

            for (const nm of frag.nightmares) {
                if (nm.risk_score > 0.6) {
                    proposals.push({
                        type:          'safety_patch',
                        source_id:     frag.record_id,
                        proposal_text: nm.text.slice(0, 500),
                        score:         nm.risk_score,
                        meta:          { reason: 'nightmare_detected' }
                    });
                }
            }

            for (const p of frag.predictions) {
                if (p.certainty > 0.6) {
                    proposals.push({
                        type:          'prediction_note',
                        source_id:     frag.record_id,
                        proposal_text: p.text.slice(0, 500),
                        score:         p.certainty,
                        meta:          { horizon_days: p.horizon_days }
                    });
                }
            }
        }

        proposals.sort((a, b) => b.score - a.score);
        return proposals;
    }

    // ─── Phase 6: Reintegration ───────────────────────────────────────────────

    async _reintegration_phase(proposals, human_review) {
        const applied = [];
        const queued  = [];

        for (const p of proposals) {
            try {
                const text = p.proposal_text;

                if (!this.safety_filter_fn(text)) {
                    queued.push({ proposal: p, status: 'filtered_rejected' });
                    continue;
                }

                if (p.type === 'refine' && p.score > 0.8 && !human_review) {
                    await this._store_belief(text, 'dream.auto');
                    applied.push({ proposal: p, status: 'auto_applied' });
                } else {
                    queued.push({ proposal: p, status: 'awaiting_review', timestamp: iso() });
                }
            } catch (error) {
                this._log('warn', 'Reintegration error', { error: error.message });
                queued.push({ proposal: p, status: 'error', error: error.message });
            }
        }

        if (queued.length > 0) {
            this.emit('dream:update:queue', { queued, ts: iso(), total: queued.length });
        }

        return { applied, queued };
    }

    // ─── Generation Helpers ───────────────────────────────────────────────────

    async _generate_counterfactuals(text, n = 3) {
        const prompt = `Generate ${n} alternate plausible interpretations of: "${text.slice(0, 150)}"\nShort, crisp alternatives.`;
        return await this._call_creative(prompt, n);
    }

    async _generate_nightmares(text, aggression = 0.6, n = 2) {
        const outs = [];
        for (let i = 0; i < n; i++) {
            const prompt = `Threat simulation: Create adversarial scenario or failure mode related to: "${text.slice(0, 150)}"\nMake realistic, explain detection method.`;
            const raw = (await this._call_creative(prompt, 1))[0];
            const risk_score = Math.min(0.99, 0.2 + 0.02 * raw.split(' ').length);
            outs.push({ text: raw.slice(0, 600), risk_score });
        }
        return outs;
    }

    async _generate_sensory(text, n = 2) {
        const outs = [];
        for (let i = 0; i < n; i++) {
            const prompt = `Create vivid sensory description blending: "${text.slice(0, 150)}"\nOne paragraph, imaginative, labeled fictional.`;
            const raw = (await this._call_creative(prompt, 1))[0];
            outs.push({ text: raw.slice(0, 500), type: 'sensory' });
        }
        return outs;
    }

    async _generate_predictions(text, horizon_days = 90, n = 3) {
        const outs = [];
        for (let i = 0; i < n; i++) {
            const h = Math.floor(horizon_days * (0.2 + 0.8 * Math.random()));
            const prompt = `Predict plausible future (~${h} days) from: "${text.slice(0, 150)}"\nInclude uncertainty and watch-indicators.`;
            const raw = (await this._call_creative(prompt, 1))[0];
            const certainty = Math.min(0.99, 0.3 + 0.01 * raw.split(' ').length);
            outs.push({ text: raw.slice(0, 600), certainty, horizon_days: h });
        }
        return outs;
    }

    // ─── Scoring & Storage ────────────────────────────────────────────────────

    _score_support(candidate_text, fragment) {
        try {
            if (fragment.text.toLowerCase().includes(candidate_text.slice(0, 30).toLowerCase())) {
                return 0.55 + Math.random() * 0.3;
            }
            return 0.45 + Math.random() * 0.2;
        } catch (e) {
            return 0.5;
        }
    }

    async _store_belief(text, source = 'dream') {
        try {
            if (this.transmitter && typeof this.transmitter.addItem === 'function') {
                const embedding = await this.embedding_fn(text);
                return await this.transmitter.addItem({
                    text,
                    embedding,
                    meta: { source, stored_by: 'dream_engine', ts: iso() }
                });
            }
        } catch (error) {
            this._log('warn', 'Failed to store belief', { error: error.message });
        }
        return { id: uid('mem'), text, meta: { source } };
    }

    // ─── Report ───────────────────────────────────────────────────────────────

    _compile_report(fragments, proposals, applied, queued, elapsed) {
        const summary = {
            id:              uid('report'),
            ts:              iso(),
            fragments_count: fragments.length,
            top_fragment:    fragments[0]?.text.slice(0, 200) || '',
            proposals_count: proposals.length,
            applied_count:   applied.length,
            queued_count:    queued.length,
            elapsed_seconds: Math.round(elapsed / 1000),
            dream_quality:   this._computeDreamQuality(fragments, proposals)
        };

        const details = {
            fragments: fragments.slice(0, 50).map(f => f.to_dict()),
            proposals: proposals.slice(0, 50),
            applied:   applied.slice(0, 20),
            queued:    queued.slice(0, 100)
        };

        return { summary, details };
    }

    _computeDreamQuality(fragments, proposals) {
        const propTypes = new Set(proposals.map(p => p.type)).size;
        const score = Math.min(1.0, (fragments.length / 50 + propTypes / 3) / 2);
        return Math.round(score * 100) / 100;
    }

    async _store_report(report) {
        try {
            const filename = path.join(this.config.stateDir, `dream_report_${Date.now()}.json`);
            await fs.writeFile(filename, JSON.stringify(report, null, 2));
            this.dream_reports.push(filename);

            if (this.dream_reports.length > 30) {
                const old = this.dream_reports.shift();
                await fs.unlink(old).catch(() => {});
            }
        } catch (error) {
            this._log('warn', 'Failed to store report', { error: error.message });
        }
    }

    // ─── Background Scheduling ────────────────────────────────────────────────

    /**
     * Start a recurring background dream cycle.
     * @param {number} interval_hours  How often to dream (default: 24)
     * @param {number} since_hours     How far back each cycle looks (default: 24)
     */
    start_background(interval_hours = 24, since_hours = 24) {
        if (this._running) {
            this._log('warn', 'Background dream cycle already running');
            return;
        }
        this._running = true;
        this._log('info', `Starting background dream cycles every ${interval_hours}h`);

        this._worker = setInterval(async () => {
            try {
                await this.run(since_hours);
            } catch (error) {
                this._log('error', 'Background dream cycle failed', { error: error.message });
            }
        }, interval_hours * 60 * 60 * 1000);
    }

    stop_background() {
        if (this._worker) {
            clearInterval(this._worker);
            this._worker = null;
            this._running = false;
            this._log('info', 'Background dream cycles stopped');
        }
    }

    // ─── Serialization ────────────────────────────────────────────────────────

    toJSON() {
        return {
            name:                 this.name,
            config:               this.config,
            cycles_completed:     this.cycles_completed,
            principles_distilled: this.principles_distilled,
            dream_reports:        this.dream_reports
        };
    }

    static fromJSON(data, opts = {}) {
        const engine = new DreamEngine({ ...opts, name: data.name, ...data.config });
        engine.cycles_completed     = data.cycles_completed     ?? 0;
        engine.principles_distilled = data.principles_distilled ?? 0;
        engine.dream_reports        = data.dream_reports        ?? [];
        return engine;
    }

    // ─── Internals ────────────────────────────────────────────────────────────

    async _call_creative(prompt, n = 1) {
        try {
            const outs = await this.creative_fn(prompt, n);
            return outs.map(o => this.safety_filter_fn(o) ? o : '(filtered)');
        } catch (error) {
            this._log('warn', 'Creative generation failed', { error: error.message });
            return [prompt.slice(0, 250) + ' (simulated)'];
        }
    }

    _defaultEmbed(text) {
        const hash = crypto.createHash('sha256').update(text).digest();
        const vec  = [];
        for (let i = 0; i < 128; i++) {
            vec.push((hash[i % hash.length] / 255.0) * 2.0 - 1.0);
        }
        return vec;
    }

    _defaultCreative(prompt, n = 1) {
        return Array.from({ length: n }, (_, i) =>
            `[simulated creative #${i + 1}] ${prompt.slice(0, 250)}`
        );
    }

    _abstract_text(text) {
        return text.length > 200 ? text.slice(0, 197) + '...' : text;
    }

    _log(level, msg, meta = {}) {
        const ts   = iso();
        const line = `[${this.name}] [${level.toUpperCase()}] ${msg}`;
        if (level === 'error')      console.error(line, Object.keys(meta).length ? meta : '');
        else if (level === 'warn')  console.warn(line,  Object.keys(meta).length ? meta : '');
        else                        console.log(line,   Object.keys(meta).length ? meta : '');
        this.emit('log', { level, msg, meta, ts });
    }
}

export default DreamEngine;
