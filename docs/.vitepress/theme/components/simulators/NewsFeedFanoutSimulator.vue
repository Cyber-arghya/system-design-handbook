<script setup lang="ts">
import { ref, computed } from 'vue';

const mode = ref<'push' | 'hybrid'>('push');
const followers = ref(500);

const sim = computed(() => {
  const isCelebrity = followers.value >= 1_000_000;
  const writesQueued = mode.value === 'push' ? followers.value : isCelebrity ? 1 : followers.value;
  const estimatedDelaySec = Number((writesQueued / 50_000).toFixed(2));
  const readTimeMergeCost = mode.value === 'hybrid' && isCelebrity ? '1 extra Redis ZUNION (~2ms)' : '0ms (pre-computed)';

  return {
    isCelebrity,
    writesQueued: writesQueued.toLocaleString(),
    estimatedDelaySec,
    readTimeMergeCost,
  };
});
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">News Feed Fan-Out Simulator (Push vs Hybrid)</h4>
        <p class="sdh-tool-sub">50M-follower Celebrity post korle Pure Fan-out on Write queue jam kore — Hybrid kivabe bachay dekhun.</p>
      </div>
      <div class="sdh-btn-row" style="margin: 0;">
        <button type="button" class="sdh-btn" :class="{ active: mode === 'push' }" @click="mode = 'push'">Pure Push (Fan-out on Write)</button>
        <button type="button" class="sdh-btn" :class="{ active: mode === 'hybrid' }" @click="mode = 'hybrid'">Hybrid (Push + Pull Celebs)</button>
      </div>
    </div>

    <div class="sdh-btn-row">
      <button type="button" class="sdh-btn" @click="followers = 500">Normal User (500 followers)</button>
      <button type="button" class="sdh-btn chaos" @click="followers = 50_000_000">Chaos: Trigger Celebrity Post (50M followers)</button>
    </div>

    <div class="sdh-grid-3">
      <div class="sdh-stat">
        <div class="sdh-stat-label">Redis Timeline Writes Triggered</div>
        <div class="sdh-stat-value" :style="{ color: sim.estimatedDelaySec > 5 ? '#f87171' : '#34d399' }">
          {{ sim.writesQueued }}
        </div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Est. Fan-Out Queue Lag</div>
        <div class="sdh-stat-value">{{ sim.estimatedDelaySec }}s</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Read-Time Merge Overhead</div>
        <div class="sdh-stat-value" style="font-size: 0.95rem;">{{ sim.readTimeMergeCost }}</div>
      </div>
    </div>
  </div>
</template>
