<script setup lang="ts">
import { ref, computed } from 'vue';

const sloPct = ref(99.95);
const windowDays = ref(30);
const monthlyRequestsM = ref(100);

const stats = computed(() => {
  const errorFraction = 1 - sloPct.value / 100;
  const totalMinutes = windowDays.value * 24 * 60;
  const budgetMinutes = totalMinutes * errorFraction;
  const allowedFailedReqs = Math.round(monthlyRequestsM.value * 1_000_000 * errorFraction);

  // Google SRE multi-window burn rates:
  // Page (2% budget in 1h) => burn rate = 14.4x (for 30d)
  // Page (5% budget in 6h) => burn rate = 6x
  // Ticket (10% budget in 3d) => burn rate = 1x
  const page1hErrPct = (errorFraction * 14.4 * 100).toFixed(3);
  const page6hErrPct = (errorFraction * 6 * 100).toFixed(3);

  return {
    budgetMinutes: budgetMinutes >= 60 ? `${(budgetMinutes / 60).toFixed(2)} hrs` : `${budgetMinutes.toFixed(1)} min`,
    allowedFailedReqs: allowedFailedReqs.toLocaleString(),
    page1hErrPct,
    page6hErrPct,
  };
});
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">SLO Error Budget & Burn-Rate Calculator</h4>
        <p class="sdh-tool-sub">SLO target dile 30-day Error Budget ar Google SRE multi-window burn-rate alert threshold ber kore dey.</p>
      </div>
      <span class="sdh-badge ok">SRE Alerting</span>
    </div>

    <div class="sdh-grid-3">
      <label class="sdh-field">
        <span>SLO Target: <strong>{{ sloPct }}%</strong></span>
        <select v-model.number="sloPct" class="sdh-select">
          <option :value="99">99%</option>
          <option :value="99.5">99.5%</option>
          <option :value="99.9">99.9%</option>
          <option :value="99.95">99.95%</option>
          <option :value="99.99">99.99%</option>
        </select>
      </label>
      <label class="sdh-field">
        <span>Compliance Window: <strong>{{ windowDays }} days</strong></span>
        <input v-model.number="windowDays" type="range" min="7" max="90" step="1" />
      </label>
      <label class="sdh-field">
        <span>Monthly Traffic: <strong>{{ monthlyRequestsM }}M reqs</strong></span>
        <input v-model.number="monthlyRequestsM" type="range" min="1" max="1000" step="5" />
      </label>
    </div>

    <div class="sdh-grid-4" style="margin-top: 14px;">
      <div class="sdh-stat">
        <div class="sdh-stat-label">Time Error Budget</div>
        <div class="sdh-stat-value">{{ stats.budgetMinutes }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Allowed Failed Requests</div>
        <div class="sdh-stat-value">{{ stats.allowedFailedReqs }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">1h Page Alert (14.4x burn)</div>
        <div class="sdh-stat-value">&gt; {{ stats.page1hErrPct }}% err</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">6h Page Alert (6x burn)</div>
        <div class="sdh-stat-value">&gt; {{ stats.page6hErrPct }}% err</div>
      </div>
    </div>
  </div>
</template>
