<script setup lang="ts">
import { ref, computed } from 'vue';

const strategy = ref<'rolling' | 'bluegreen' | 'canary'>('canary');
const canaryPct = ref(10);
const v2Buggy = ref(false);

const rollout = computed(() => {
  const errRate = !v2Buggy.value
    ? 0.1
    : strategy.value === 'canary'
      ? Number((0.1 + canaryPct.value * 0.2).toFixed(1))
      : strategy.value === 'bluegreen'
        ? 20.0
        : 10.0;

  const blastRadius = !v2Buggy.value
    ? '0% impacted'
    : strategy.value === 'canary'
      ? `${canaryPct.value}% traffic impacted`
      : strategy.value === 'bluegreen'
        ? '100% traffic impacted (until instant switch back!)'
        : '50% pods serving errors';

  return { errRate, blastRadius };
});

function rollback() {
  v2Buggy.value = false;
  canaryPct.value = 0;
}
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Deployment Rollout & Blast Radius Simulator</h4>
        <p class="sdh-tool-sub">Rolling vs Blue-Green vs Canary-te buggy v2 deploy korle blast radius koto hoy dekhun.</p>
      </div>
      <div class="sdh-btn-row" style="margin: 0;">
        <button type="button" class="sdh-btn" :class="{ active: strategy === 'rolling' }" @click="strategy = 'rolling'">Rolling</button>
        <button type="button" class="sdh-btn" :class="{ active: strategy === 'bluegreen' }" @click="strategy = 'bluegreen'">Blue-Green</button>
        <button type="button" class="sdh-btn" :class="{ active: strategy === 'canary' }" @click="strategy = 'canary'">Canary</button>
      </div>
    </div>

    <label v-if="strategy === 'canary'" class="sdh-field" style="max-width: 340px;">
      <span>Canary v2 Traffic Share: <strong>{{ canaryPct }}%</strong></span>
      <input v-model.number="canaryPct" type="range" min="0" max="100" step="5" />
    </label>

    <div class="sdh-btn-row">
      <button type="button" class="sdh-btn chaos" @click="v2Buggy = true">Chaos: Deploy Buggy v2 (20% 500 Errors)</button>
      <button type="button" class="sdh-btn active" @click="rollback">Instant Rollback to v1</button>
    </div>

    <div class="sdh-grid-3">
      <div class="sdh-stat">
        <div class="sdh-stat-label">v2 Health</div>
        <div class="sdh-stat-value" :style="{ color: v2Buggy ? '#f87171' : '#34d399' }">
          {{ v2Buggy ? 'BUGGY (500s)' : 'HEALTHY v1/v2' }}
        </div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Global Error Rate</div>
        <div class="sdh-stat-value" :style="{ color: rollout.errRate > 1 ? '#f87171' : '#34d399' }">
          {{ rollout.errRate }}%
        </div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Blast Radius</div>
        <div class="sdh-stat-value" style="font-size: 0.95rem;">{{ rollout.blastRadius }}</div>
      </div>
    </div>
  </div>
</template>
