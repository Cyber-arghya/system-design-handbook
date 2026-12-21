<script setup lang="ts">
import { ref, computed } from 'vue';

const dauMillions = ref(10);
const writesPerUser = ref(0.5);
const readWriteRatio = ref(50);
const peakMultiplier = ref(3);
const rowBytes = ref(500);
const retentionYears = ref(5);
const rpsPerServer = ref(1500);

const SECONDS_PER_DAY = 86400;

const metrics = computed(() => {
  const dau = dauMillions.value * 1_000_000;
  const writesPerDay = dau * writesPerUser.value;
  const avgWriteQps = writesPerDay / SECONDS_PER_DAY;
  const avgReadQps = avgWriteQps * readWriteRatio.value;
  const peakWriteQps = avgWriteQps * peakMultiplier.value;
  const peakReadQps = avgReadQps * peakMultiplier.value;

  const totalRows = writesPerDay * 365 * retentionYears.value;
  const storageBytes = totalRows * rowBytes.value;
  const storageTb = storageBytes / 1e12;

  const ingressMbps = ((peakWriteQps * rowBytes.value * 8) / 1e6).toFixed(2);
  const egressMbps = ((peakReadQps * rowBytes.value * 8) / 1e6).toFixed(2);

  // 80/20 rule: cache 20% of daily active read working set (or 1 day hot writes * 20%)
  const dailyReadBytes = avgReadQps * SECONDS_PER_DAY * rowBytes.value;
  const cacheGb = Math.max(0.5, (dailyReadBytes * 0.2 * 1.25) / 1e9); // 1.25x Redis metadata overhead

  const totalPeakQps = peakWriteQps + peakReadQps;
  const minServers = Math.max(2, Math.ceil((totalPeakQps / rpsPerServer.value) * 1.3)); // +30% headroom

  return {
    avgWriteQps: Math.ceil(avgWriteQps).toLocaleString(),
    peakWriteQps: Math.ceil(peakWriteQps).toLocaleString(),
    avgReadQps: Math.ceil(avgReadQps).toLocaleString(),
    peakReadQps: Math.ceil(peakReadQps).toLocaleString(),
    storageTb: storageTb >= 1 ? `${storageTb.toFixed(2)} TB` : `${(storageTb * 1000).toFixed(1)} GB`,
    ingressMbps,
    egressMbps,
    cacheGb: cacheGb >= 1000 ? `${(cacheGb / 1000).toFixed(2)} TB` : `${cacheGb.toFixed(1)} GB`,
    minServers,
  };
});

function applyPreset(preset: 'url' | 'twitter' | 'chat') {
  if (preset === 'url') {
    dauMillions.value = 10;
    writesPerUser.value = 0.1;
    readWriteRatio.value = 100;
    peakMultiplier.value = 3;
    rowBytes.value = 500;
    retentionYears.value = 5;
  } else if (preset === 'twitter') {
    dauMillions.value = 150;
    writesPerUser.value = 2;
    readWriteRatio.value = 40;
    peakMultiplier.value = 3;
    rowBytes.value = 600;
    retentionYears.value = 5;
  } else {
    dauMillions.value = 50;
    writesPerUser.value = 40;
    readWriteRatio.value = 2;
    peakMultiplier.value = 4;
    rowBytes.value = 250;
    retentionYears.value = 3;
  }
}
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Capacity Estimation Calculator</h4>
        <p class="sdh-tool-sub">DAU, read/write ratio, ar payload size dile live QPS, storage, bandwidth, cache RAM ar server count ber hobe.</p>
      </div>
      <div class="sdh-btn-row" style="margin: 0;">
        <button type="button" class="sdh-btn" @click="applyPreset('url')">Preset: URL Shortener</button>
        <button type="button" class="sdh-btn" @click="applyPreset('twitter')">Preset: Social Feed</button>
        <button type="button" class="sdh-btn" @click="applyPreset('chat')">Preset: Chat App</button>
      </div>
    </div>

    <div class="sdh-grid-3">
      <label class="sdh-field">
        <span>DAU (Millions): <strong>{{ dauMillions }}M</strong></span>
        <input v-model.number="dauMillions" type="range" min="1" max="500" step="1" />
      </label>
      <label class="sdh-field">
        <span>Writes / user / day: <strong>{{ writesPerUser }}</strong></span>
        <input v-model.number="writesPerUser" type="range" min="0.1" max="50" step="0.1" />
      </label>
      <label class="sdh-field">
        <span>Read : Write ratio: <strong>{{ readWriteRatio }}:1</strong></span>
        <input v-model.number="readWriteRatio" type="range" min="1" max="200" step="1" />
      </label>
      <label class="sdh-field">
        <span>Peak multiplier: <strong>{{ peakMultiplier }}x</strong></span>
        <input v-model.number="peakMultiplier" type="range" min="1" max="10" step="1" />
      </label>
      <label class="sdh-field">
        <span>Avg record size: <strong>{{ rowBytes }} B</strong></span>
        <input v-model.number="rowBytes" type="range" min="100" max="4096" step="50" />
      </label>
      <label class="sdh-field">
        <span>Retention: <strong>{{ retentionYears }} yrs</strong></span>
        <input v-model.number="retentionYears" type="range" min="1" max="10" step="1" />
      </label>
    </div>

    <div class="sdh-grid-4" style="margin-top: 14px;">
      <div class="sdh-stat">
        <div class="sdh-stat-label">Avg / Peak Write QPS</div>
        <div class="sdh-stat-value">{{ metrics.avgWriteQps }} / {{ metrics.peakWriteQps }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Avg / Peak Read QPS</div>
        <div class="sdh-stat-value">{{ metrics.avgReadQps }} / {{ metrics.peakReadQps }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">{{ retentionYears }}-Yr Storage</div>
        <div class="sdh-stat-value">{{ metrics.storageTb }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">80/20 Cache RAM</div>
        <div class="sdh-stat-value">{{ metrics.cacheGb }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Peak Ingress / Egress</div>
        <div class="sdh-stat-value">{{ metrics.ingressMbps }} / {{ metrics.egressMbps }} Mbps</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Est. App Servers (30% headroom)</div>
        <div class="sdh-stat-value">{{ metrics.minServers }} nodes</div>
      </div>
    </div>
  </div>
</template>
