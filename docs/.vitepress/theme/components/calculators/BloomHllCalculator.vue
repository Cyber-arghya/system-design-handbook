<script setup lang="ts">
import { ref, computed } from 'vue';

const itemsMillions = ref(100);
const falsePositivePct = ref(1);
const hllBits = ref(14); // Redis HLL uses 14 bits = 16,384 registers (~12 KB)

const calc = computed(() => {
  const n = itemsMillions.value * 1_000_000;
  const p = falsePositivePct.value / 100;
  const ln2 = Math.LN2;
  const bits = Math.ceil((-n * Math.log(p)) / (ln2 * ln2));
  const optimalHashes = Math.max(1, Math.round((bits / n) * ln2));
  const mb = bits / 8 / (1024 * 1024);

  // Exact HashSet comparison (~64 bytes per 16-char string + pointer overhead)
  const exactSetGb = (n * 64) / (1024 * 1024 * 1024);

  // HLL: m = 2^b registers, 6 bits each, error = 1.04 / sqrt(m)
  const hllRegisters = Math.pow(2, hllBits.value);
  const hllKb = ((hllRegisters * 6) / 8 / 1024).toFixed(2);
  const hllErrorPct = ((1.04 / Math.sqrt(hllRegisters)) * 100).toFixed(2);

  return {
    bloomRam: mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(2)} MB`,
    optimalHashes,
    bitsPerItem: (bits / n).toFixed(1),
    exactSetGb: `${exactSetGb.toFixed(2)} GB`,
    hllKb,
    hllErrorPct,
  };
});
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Bloom Filter & HyperLogLog Sizer</h4>
        <p class="sdh-tool-sub">Expected items `n` ar false-positive rate `p` dile exact RAM size ar hash function count `k` calculate kore.</p>
      </div>
      <span class="sdh-badge ok">Probabilistic Math</span>
    </div>

    <div class="sdh-grid-3">
      <label class="sdh-field">
        <span>Expected Items (n): <strong>{{ itemsMillions }}M</strong></span>
        <input v-model.number="itemsMillions" type="range" min="1" max="1000" step="5" />
      </label>
      <label class="sdh-field">
        <span>False Positive Rate (p): <strong>{{ falsePositivePct }}%</strong></span>
        <select v-model.number="falsePositivePct" class="sdh-select">
          <option :value="5">5% (0.05)</option>
          <option :value="1">1% (0.01)</option>
          <option :value="0.1">0.1% (0.001)</option>
          <option :value="0.01">0.01% (0.0001)</option>
        </select>
      </label>
      <label class="sdh-field">
        <span>HLL Precision (b bits): <strong>{{ hllBits }}</strong></span>
        <input v-model.number="hllBits" type="range" min="10" max="16" step="1" />
      </label>
    </div>

    <div class="sdh-grid-4" style="margin-top: 14px;">
      <div class="sdh-stat">
        <div class="sdh-stat-label">Bloom Filter RAM</div>
        <div class="sdh-stat-value">{{ calc.bloomRam }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Optimal Hashes (k)</div>
        <div class="sdh-stat-value">{{ calc.optimalHashes }} ({{ calc.bitsPerItem }} b/item)</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Exact HashSet RAM</div>
        <div class="sdh-stat-value">{{ calc.exactSetGb }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">HyperLogLog RAM / Error</div>
        <div class="sdh-stat-value">{{ calc.hllKb }} KB (±{{ calc.hllErrorPct }}%)</div>
      </div>
    </div>
  </div>
</template>
