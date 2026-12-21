<script setup lang="ts">
import { ref, computed } from 'vue';

const nodeCount = ref(4);
const vnodes = ref(40);
const totalKeys = 1000;

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function assignConsistent(nCount: number, vn: number): number[] {
  const ring: { pos: number; node: number }[] = [];
  for (let n = 0; n < nCount; n += 1) {
    for (let v = 0; v < vn; v += 1) {
      ring.push({ pos: hashStr(`node-${n}-v-${v}`), node: n });
    }
  }
  ring.sort((a, b) => a.pos - b.pos);

  const owners: number[] = [];
  for (let k = 0; k < totalKeys; k += 1) {
    const kh = hashStr(`key-${k}`);
    let lo = 0;
    let hi = ring.length - 1;
    let idx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ring[mid].pos >= kh) {
        idx = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    owners.push(ring[idx].node);
  }
  return owners;
}

const comparison = computed(() => {
  const before = assignConsistent(nodeCount.value, vnodes.value);
  const after = assignConsistent(nodeCount.value + 1, vnodes.value);
  let consistentMoved = 0;
  let modMoved = 0;

  const counts = Array.from({ length: nodeCount.value }, () => 0);
  for (let k = 0; k < totalKeys; k += 1) {
    counts[before[k]] += 1;
    if (before[k] !== after[k]) consistentMoved += 1;
    const kh = hashStr(`key-${k}`);
    if (kh % nodeCount.value !== kh % (nodeCount.value + 1)) modMoved += 1;
  }

  return {
    consistentPct: ((consistentMoved / totalKeys) * 100).toFixed(1),
    modPct: ((modMoved / totalKeys) * 100).toFixed(1),
    counts,
  };
});

// Ring points for SVG visualization
const ringDots = computed(() => {
  const dots: { x: number; y: number; color: string }[] = [];
  const palette = ['#60a5fa', '#34d399', '#fbbf24', '#f472b6', '#a78bfa', '#fb7185', '#2dd4bf', '#f97316'];
  const shownVnodes = Math.min(vnodes.value, 16);
  for (let n = 0; n < nodeCount.value; n += 1) {
    for (let v = 0; v < shownVnodes; v += 1) {
      const angle = (hashStr(`node-${n}-v-${v}`) / 0xffffffff) * Math.PI * 2;
      dots.push({
        x: 90 + Math.cos(angle) * 68,
        y: 90 + Math.sin(angle) * 68,
        color: palette[n % palette.length],
      });
    }
  }
  return dots;
});
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Consistent Hashing Ring & Virtual Nodes Simulator</h4>
        <p class="sdh-tool-sub">1-ta notun node add korle `hash % N` vs Consistent Hashing-e koto % key move hoy ta live dekhun.</p>
      </div>
      <span class="sdh-badge ok">1,000 Keys Simulated</span>
    </div>

    <div class="sdh-grid-2">
      <label class="sdh-field">
        <span>Physical Nodes: <strong>{{ nodeCount }}</strong></span>
        <input v-model.number="nodeCount" type="range" min="2" max="8" step="1" />
      </label>
      <label class="sdh-field">
        <span>Virtual Nodes / Server: <strong>{{ vnodes }}</strong></span>
        <input v-model.number="vnodes" type="range" min="1" max="150" step="1" />
      </label>
    </div>

    <div class="sdh-btn-row">
      <button type="button" class="sdh-btn chaos" @click="vnodes = 1">Chaos: Set Vnodes = 1 (Uneven Skew)</button>
      <button type="button" class="sdh-btn active" @click="vnodes = 100">Set Vnodes = 100 (Balanced)</button>
      <button type="button" class="sdh-btn" @click="nodeCount = Math.min(8, nodeCount + 1)">+ Add 1 Node</button>
    </div>

    <div class="sdh-grid-3" style="align-items: center;">
      <div style="display: flex; justify-content: center;">
        <svg width="180" height="180" viewBox="0 0 180 180">
          <circle cx="90" cy="90" r="68" fill="none" stroke="var(--vp-c-divider)" stroke-width="2" />
          <circle v-for="(d, i) in ringDots" :key="i" :cx="d.x" :cy="d.y" r="4" :fill="d.color" />
        </svg>
      </div>

      <div class="sdh-stat">
        <div class="sdh-stat-label">Keys Moved on +1 Node (Consistent)</div>
        <div class="sdh-stat-value" style="color: #34d399;">{{ comparison.consistentPct }}%</div>
        <div class="sdh-tool-sub">Ideal ≈ {{ (100 / (nodeCount + 1)).toFixed(1) }}%</div>
      </div>

      <div class="sdh-stat">
        <div class="sdh-stat-label">Keys Moved with Naive `hash % N`</div>
        <div class="sdh-stat-value" style="color: #f87171;">{{ comparison.modPct }}%</div>
        <div class="sdh-tool-sub">Distribution: [{{ comparison.counts.join(', ') }}]</div>
      </div>
    </div>
  </div>
</template>
