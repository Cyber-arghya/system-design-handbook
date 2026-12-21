<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import curriculum from '../../curriculum.json';

interface ModuleItem {
  number: number;
  slug: string;
  title: string;
}

interface TrackItem {
  number: number;
  title: string;
  slug: string;
  tagline: string;
  modules: ModuleItem[];
}

const tracks = curriculum.tracks as TrackItem[];
const STORAGE_KEY = 'sdh_completed_modules_v1';

const completed = ref<Set<string>>(new Set());
const expandedTrack = ref<number | null>(1);
const filterMode = ref<'all' | 'todo' | 'done'>('all');

const totalModules = computed(() => tracks.reduce((sum, t) => sum + t.modules.length, 0));
const completedCount = computed(() => completed.value.size);
const progressPct = computed(() => Math.round((completedCount.value / totalModules.value) * 100));

function moduleKey(trackSlug: string, modSlug: string) {
  return `${trackSlug}/${modSlug}`;
}

function isDone(trackSlug: string, modSlug: string) {
  return completed.value.has(moduleKey(trackSlug, modSlug));
}

function trackDoneCount(track: TrackItem) {
  return track.modules.filter((m) => isDone(track.slug, m.slug)).length;
}

function save() {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...completed.value]));
  }
}

function toggleModule(trackSlug: string, modSlug: string) {
  const key = moduleKey(trackSlug, modSlug);
  const next = new Set(completed.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  completed.value = next;
  save();
}

function markTrack(track: TrackItem, done: boolean) {
  const next = new Set(completed.value);
  for (const m of track.modules) {
    const key = moduleKey(track.slug, m.slug);
    if (done) next.add(key);
    else next.delete(key);
  }
  completed.value = next;
  save();
}

function resetAll() {
  completed.value = new Set();
  save();
}

function filteredModules(track: TrackItem) {
  if (filterMode.value === 'all') return track.modules;
  return track.modules.filter((m) => (filterMode.value === 'done' ? isDone(track.slug, m.slug) : !isDone(track.slug, m.slug)));
}

onMounted(() => {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) completed.value = new Set(JSON.parse(raw));
  } catch {
    completed.value = new Set();
  }
});
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h3 class="sdh-tool-title">Skill Tree & Progress Tracker</h3>
        <p class="sdh-tool-sub">
          Apnar progress browser-er <code>localStorage</code>-e save thake — kono login ba backend lage na.
        </p>
      </div>
      <span class="sdh-badge ok">{{ completedCount }} / {{ totalModules }} Modules ({{ progressPct }}%)</span>
    </div>

    <div class="sdh-progress-wrap">
      <div class="sdh-progress-fill" :style="{ width: `${progressPct}%` }" />
    </div>

    <div class="sdh-btn-row" style="justify-content: space-between; align-items: center;">
      <div style="display: flex; gap: 6px; flex-wrap: wrap;">
        <button type="button" class="sdh-btn" :class="{ active: filterMode === 'all' }" @click="filterMode = 'all'">
          All ({{ totalModules }})
        </button>
        <button type="button" class="sdh-btn" :class="{ active: filterMode === 'todo' }" @click="filterMode = 'todo'">
          Remaining ({{ totalModules - completedCount }})
        </button>
        <button type="button" class="sdh-btn" :class="{ active: filterMode === 'done' }" @click="filterMode = 'done'">
          Completed ({{ completedCount }})
        </button>
      </div>
      <button type="button" class="sdh-btn chaos" @click="resetAll">Reset Progress</button>
    </div>

    <div class="sdh-track-list">
      <div v-for="track in tracks" :key="track.number" class="sdh-track-card">
        <div class="sdh-track-head" @click="expandedTrack = expandedTrack === track.number ? null : track.number">
          <div>
            <strong>Track {{ String(track.number).padStart(2, '0') }} · {{ track.title }}</strong>
            <div class="sdh-tool-sub">{{ track.tagline }}</div>
          </div>
          <div class="sdh-track-meta">
            <span class="sdh-badge" :class="{ ok: trackDoneCount(track) === track.modules.length }">
              {{ trackDoneCount(track) }} / {{ track.modules.length }}
            </span>
            <span>{{ expandedTrack === track.number ? '▲' : '▼' }}</span>
          </div>
        </div>

        <div v-if="expandedTrack === track.number" class="sdh-track-body">
          <div class="sdh-btn-row" style="margin-top: 0;">
            <a :href="`/${track.slug}/`" class="sdh-btn">Open Track Overview →</a>
            <button type="button" class="sdh-btn" @click="markTrack(track, true)">Mark All Done</button>
            <button type="button" class="sdh-btn" @click="markTrack(track, false)">Clear Track</button>
          </div>
          <div class="sdh-mod-list">
            <div v-for="m in filteredModules(track)" :key="m.slug" class="sdh-mod-row">
              <label class="sdh-mod-check">
                <input type="checkbox" :checked="isDone(track.slug, m.slug)" @change="toggleModule(track.slug, m.slug)" />
                <span :class="{ done: isDone(track.slug, m.slug) }">
                  {{ String(m.number).padStart(2, '0') }}. {{ m.title }}
                </span>
              </label>
              <a :href="`/${track.slug}/${m.slug}`" class="sdh-mod-link">Read →</a>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sdh-progress-wrap {
  width: 100%;
  height: 10px;
  border-radius: 999px;
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  overflow: hidden;
  margin-bottom: 12px;
}

.sdh-progress-fill {
  height: 100%;
  background: var(--vp-c-brand-1);
  transition: width 0.25s ease;
}

.sdh-track-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sdh-track-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
  overflow: hidden;
}

.sdh-track-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  cursor: pointer;
}

.sdh-track-head:hover {
  background: var(--vp-c-bg-soft);
}

.sdh-track-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.sdh-track-body {
  padding: 12px 14px;
  border-top: 1px solid var(--vp-c-divider);
}

.sdh-mod-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sdh-mod-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 8px;
  border-radius: 6px;
}

.sdh-mod-row:hover {
  background: var(--vp-c-bg-soft);
}

.sdh-mod-check {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  font-size: 0.9rem;
}

.sdh-mod-check .done {
  text-decoration: line-through;
  color: var(--vp-c-text-3);
}

.sdh-mod-link {
  font-size: 0.82rem;
  font-weight: 600;
  flex-shrink: 0;
}
</style>
