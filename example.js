/**
 * agent-dream — quick start example
 * Run: node example.js
 */

import { DreamEngine } from './index.js';

// ─── 1. Minimal setup (no memory system, no Ollama required) ─────────────────

const engine = new DreamEngine({
    name:              'MyAgent',
    human_review:      true,    // Queue proposals — don't auto-apply
    enable_distillation: true,  // Extract wisdom principles
    stateDir:          './.dream-state',

    // Override creative_fn to avoid needing Ollama for this demo
    creative_fn: async (prompt, n = 1) => {
        return Array.from({ length: n }, (_, i) =>
            `[demo response ${i + 1}] Reflection on: ${prompt.slice(0, 80)}`
        );
    }
});

await engine.init();

// ─── 2. Wire up event listeners ──────────────────────────────────────────────

engine.on('dream:complete', ({ summary }) => {
    console.log('\n✅ Dream complete:');
    console.log(`  Fragments: ${summary.fragments_count}`);
    console.log(`  Proposals: ${summary.proposals_count}`);
    console.log(`  Queued:    ${summary.queued_count}`);
    console.log(`  Quality:   ${summary.dream_quality}`);
    console.log(`  Elapsed:   ${summary.elapsed_seconds}s`);
});

engine.on('distilled:principle', ({ principle, confidence }) => {
    console.log(`\n💎 Principle distilled (conf=${confidence}): "${principle}"`);
    // In a real system: forward this to other agents for federated learning
});

engine.on('dream:update:queue', ({ queued }) => {
    console.log(`\n📋 ${queued.length} proposals queued for review`);
    for (const q of queued.slice(0, 3)) {
        console.log(`  [${q.proposal.type}] score=${q.proposal.score?.toFixed(2)} — ${q.proposal.proposal_text?.slice(0, 80)}`);
    }
});

// ─── 3. Inject a custom memory transmitter ───────────────────────────────────

const fakeMemory = [
    { id: 'mem_1', text: 'User asked about authentication flows for JWT tokens.', meta: { category: 'security' } },
    { id: 'mem_2', text: 'Deploy failed: port 3000 was already in use by another process.', meta: { category: 'ops' } },
    { id: 'mem_3', text: 'Refactored database layer to use connection pooling, reduced latency by 40%.', meta: { category: 'performance' } },
    { id: 'mem_4', text: 'User reported that error messages are too technical and not user-friendly.', meta: { category: 'ux' } },
];

engine.transmitter = {
    async getRecentInteractions(hours) { return fakeMemory; },
    async search(query, embedding, k)  { return fakeMemory.slice(0, k); },
    async addItem(item) {
        const id = `stored_${Date.now()}`;
        fakeMemory.push({ ...item, id });
        console.log(`\n📥 Belief stored: "${item.text.slice(0, 80)}"`);
        return { id };
    }
};

// ─── 4. Run a single dream cycle ─────────────────────────────────────────────

console.log('=== Agent Dream — Example Run ===\n');
const report = await engine.run(24);

console.log('\n--- Narrative ---');
console.log(report.narrative);

// ─── 5. Serialize / restore ───────────────────────────────────────────────────

console.log('\n--- Serialize / Restore ---');
const saved   = JSON.stringify(engine.toJSON());
const { DreamEngine: DE } = await import('./index.js');
const restored = DE.fromJSON(JSON.parse(saved), {
    creative_fn: engine.creative_fn
});
console.log(`Restored cycles_completed: ${restored.cycles_completed}`);
console.log(`Restored principles_distilled: ${restored.principles_distilled}`);

// ─── 6. Background scheduling (optional) ─────────────────────────────────────

// engine.start_background(24, 24);   // Dream nightly, look back 24h
// engine.pause();                    // Suppress during user chat
// engine.resume();                   // Restart after chat
// engine.stop_background();          // Clean shutdown
