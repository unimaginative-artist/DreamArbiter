# agent-dream

Autonomous self-reflection engine for AI agents. Zero dependencies.

Gives agents the ability to **dream** — replay recent memories, twist them into counterfactuals and threat scenarios, reflect recursively on their own assumptions, and distill universal wisdom from episodic experience.

```
memories → replay → distortion → recursive reflection → wisdom distillation → proposals → memory
                                                              ↑___________________________|
                                                         (recursive wisdom loop)
```

---

## The problem it solves

An agent that only reacts to the present will:
- Repeat the same mistakes — no mechanism to learn across sessions
- Miss patterns — individual events look random without abstraction
- Accumulate stale beliefs — no process to revise or replace them
- Be blind to future risks — no systematic threat simulation

`agent-dream` adds a nightly (or on-demand) reflection cycle that turns raw experience into refined knowledge.

---

## Install

```bash
npm install agent-dream
```

No dependencies. Works in any Node.js ≥ 18 project.

---

## Quick start

```js
import { DreamEngine } from 'agent-dream';

const engine = new DreamEngine({
  ollama_model: 'llama3.2',    // Any Ollama model
  human_review: true,          // Queue proposals, don't auto-apply
  stateDir:     './.dream'
});

await engine.init();

// Wire up events
engine.on('dream:complete',       ({ summary }) => console.log(summary));
engine.on('distilled:principle',  ({ principle }) => console.log('Learned:', principle));
engine.on('dream:update:queue',   ({ queued }) => reviewProposals(queued));

// Give it a memory system
engine.transmitter = myMemorySystem;  // See Transmitter interface below

// Run on demand
const report = await engine.run(24);  // Dream about last 24 hours

// Or schedule nightly
engine.start_background(24);
```

---

## The 7 phases

### Phase 1 — Collect
Retrieves recent memories from the `transmitter`. Falls back to an empty set if no memory system is attached.

### Phase 2 — Replay
Compresses fragments into summaries. Searches for related memories to build context. Synchronous — no LLM calls.

### Phase 3 — Distortion
For each fragment, generates:
- **Counterfactuals** — alternate interpretations of what happened
- **Nightmares** — adversarial scenarios and failure modes (threat simulation)
- **Sensory blends** — creative recombinations
- **Predictions** — plausible future scenarios with estimated timelines

### Phase 4 — Recursive Meta-Reflection
Reflects on its own reflections. At depth 2 (default), the agent examines assumptions in its distortions and corrects for bias. At higher depth, it reflects on those corrections.

### Phase 4.5 — Wisdom Distillation *(the learning loop)*
The most powerful phase. Feeds all episodic fragments to the LLM with one prompt:
> *"Extract the universal principles from these events."*

Principles like `"Server startup fails if target port is occupied"` are extracted from specific events. These get stored back into memory via the transmitter — seeding the **next** dream cycle with abstract knowledge rather than raw events.

Each cycle's output feeds the next. This is the recursive self-improvement loop.

### Phase 5 — Scoring & Proposals
Ranks distortions, nightmares, and predictions by quality score. Generates typed proposals: `refine`, `safety_patch`, `prediction_note`.

### Phase 6 — Reintegration
With `human_review: true` (default), proposals are queued via `dream:update:queue` for external review. With `human_review: false`, high-confidence refines are auto-applied to memory.

---

## The Wisdom Loop (Federated Learning)

```
Cycle N:   raw memories → distill → ["Server ports can conflict", ...]
                                          ↓ stored in transmitter
Cycle N+1: collected → includes principles → distill further
                                          ↓ stored
Cycle N+2: abstract principles → even higher-level insights
```

Subscribe to `distilled:principle` to share principles across agents or nodes:

```js
engine.on('distilled:principle', ({ principle, confidence }) => {
  // Send to other agents, a central store, or a federated network
  broadcastToNetwork({ principle, confidence, from: agentId });
});
```

---

## API

### `new DreamEngine(opts?)`

| Option | Default | Description |
|--------|---------|-------------|
| `ollama_url` | `http://localhost:11434` | Ollama endpoint |
| `ollama_model` | `llama3.2` | Model for generation |
| `max_fragments` | `300` | Max memories per cycle |
| `recursive_depth` | `2` | Levels of meta-reflection |
| `nightmare_aggression` | `0.6` | Threat simulation intensity (0–1) |
| `predictive_horizon_days` | `90` | Max horizon for predictions |
| `enable_distillation` | `true` | Run wisdom distillation phase |
| `human_review` | `true` | Queue proposals (false = auto-apply) |
| `stateDir` | `./.dream-state` | Report storage directory |
| `creative_fn` | Ollama | `async (prompt, n) → string[]` override |
| `embedding_fn` | hash fallback | `async (text) → number[]` override |
| `safety_filter_fn` | allow all | `(text) → boolean` override |
| `transmitter` | null | Memory interface (see below) |

### `engine.init()` → `Promise<void>`
Must be called before `run()`. Creates stateDir.

### `engine.run(since_hours?, human_review?)` → `Promise<report>`
Run a full dream cycle. Returns the dream report.

### `engine.start_background(interval_hours?, since_hours?)`
Schedule recurring dream cycles (setInterval).

### `engine.stop_background()`
Cancel background cycles.

### `engine.pause()` / `engine.resume()`
Suppress creative generation (e.g. while a user is actively chatting).

### `engine.toJSON()` / `DreamEngine.fromJSON(data, opts?)`
Serialize and restore state across restarts. Pass injectable functions in `opts`.

---

## Events

```js
engine.on('ready',              ()                       => ...)
engine.on('dream:complete',     ({ summary, timestamp }) => ...)
engine.on('dream:error',        ({ message, ts })        => ...)
engine.on('dream:update:queue', ({ queued, ts, total })  => ...)
engine.on('distilled:principle',({ principle, confidence, source, timestamp }) => ...)
engine.on('log',                ({ level, msg, meta, ts }) => ...)
engine.on('paused',             ()                       => ...)
engine.on('resumed',            ()                       => ...)
```

---

## Transmitter interface

Attach any memory system by implementing these methods:

```js
engine.transmitter = {
  // Required: retrieve recent memories
  async getRecentInteractions(hours) {
    return [{ id, text, meta, embedding }];
  },

  // Optional: semantic search
  async search(query, embedding, k) {
    return [{ id, text, meta }];
  },

  // Optional: write beliefs back (needed for distillation loop)
  async addItem({ text, embedding, meta }) {
    return { id };
  },

  // Optional: generate embeddings
  async embed(text) {
    return Float32Array;
  }
};
```

Works out of the box with [mnemonic-memory](https://github.com/unimaginative-artist/MnemonicArbiter).

---

## Without Ollama

Inject your own `creative_fn`:

```js
import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic();

const engine = new DreamEngine({
  creative_fn: async (prompt, n = 1) => {
    const results = [];
    for (let i = 0; i < n; i++) {
      const msg = await client.messages.create({
        model: 'claude-opus-4-6',
        max_tokens: 256,
        messages: [{ role: 'user', content: prompt }]
      });
      results.push(msg.content[0].text);
    }
    return results;
  }
});
```

---

## License

MIT
