<script setup lang="ts">
import { ref, computed } from 'vue';

const n = ref(5);
const w = ref(3);
const r = ref(3);
const deadNodes = ref(0);

const analysis = computed(() => {
  const effectiveW = Math.min(w.value, n.value);
  const effectiveR = Math.min(r.value, n.value);
  const strong = effectiveR + effectiveW > n.value;
  const writeToleratedFailures = Math.max(0, n.value - effectiveW);
  const readToleratedFailures = Math.max(0, n.value - effectiveR);
  const canWrite = n.value - deadNodes.value >= effectiveW;
  const canRead = n.value - deadNodes.value >= effectiveR;

  return {
    strong,
    writeToleratedFailures,
    readToleratedFailures,
    canWrite,
    canRead,
  };
});
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Quorum (`R + W > N`) Consistency & Availability Visualizer</h4>
        <p class="sdh-tool-sub">N, W, R slider ar node failure diye dekhun kokhon Strong Consistency paben ar kokhon quorum fail korbe.</p>
      </div>
      <span class="sdh-badge" :class="analysis.strong ? 'ok' : 'warn'">
        {{ analysis.strong ? `Strong Overlap (R+W=${r + w} > N=${n})` : `Eventual / Stale Risk (R+W=${r + w} ≤ N=${n})` }}
      </span>
    </div>

    <div class="sdh-grid-4">
      <label class="sdh-field">
        <span>Replicas (N): <strong>{{ n }}</strong></span>
        <input v-model.number="n" type="range" min="3" max="7" step="2" />
      </label>
      <label class="sdh-field">
        <span>Write Quorum (W): <strong>{{ w }}</strong></span>
        <input v-model.number="w" type="range" min="1" :max="n" step="1" />
      </label>
      <label class="sdh-field">
        <span>Read Quorum (R): <strong>{{ r }}</strong></span>
        <input v-model.number="r" type="range" min="1" :max="n" step="1" />
      </label>
      <label class="sdh-field">
        <span>Chaos Dead Nodes: <strong>{{ deadNodes }}</strong></span>
        <input v-model.number="deadNodes" type="range" min="0" :max="n" step="1" />
      </label>
    </div>

    <div class="sdh-grid-4" style="margin-top: 14px;">
      <div class="sdh-stat">
        <div class="sdh-stat-label">Write Availability</div>
        <div class="sdh-stat-value" :style="{ color: analysis.canWrite ? '#34d399' : '#f87171' }">
          {{ analysis.canWrite ? 'OK' : 'BLOCKED' }}
        </div>
        <div class="sdh-tool-sub">Tolerates {{ analysis.writeToleratedFailures }} dead</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Read Availability</div>
        <div class="sdh-stat-value" :style="{ color: analysis.canRead ? '#34d399' : '#f87171' }">
          {{ analysis.canRead ? 'OK' : 'BLOCKED' }}
        </div>
        <div class="sdh-tool-sub">Tolerates {{ analysis.readToleratedFailures }} dead</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Consistency Guarantee</div>
        <div class="sdh-stat-value">{{ analysis.strong ? 'Strong' : 'Eventual' }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Live Nodes</div>
        <div class="sdh-stat-value">{{ n - deadNodes }} / {{ n }}</div>
      </div>
    </div>
  </div>
</template>
