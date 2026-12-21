<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute } from 'vitepress';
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
  modules: ModuleItem[];
}

const tracks = curriculum.tracks as TrackItem[];
const STORAGE_KEY = 'sdh_completed_modules_v1';
const route = useRoute();

const completed = ref<Set<string>>(new Set());

function loadCompleted() {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    completed.value = raw ? new Set(JSON.parse(raw)) : new Set();
  } catch {
    completed.value = new Set();
  }
}

function saveCompleted() {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify([...completed.value]));
}

const currentModule = computed(() => {
  const clean = route.path.replace(/\.html$/, '').replace(/\/+$/, '');
  const parts = clean.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const [trackSlug, modSlug] = parts;
  const track = tracks.find((t) => t.slug === trackSlug);
  if (!track) return null;
  const mod = track.modules.find((m) => m.slug === modSlug);
  if (!mod) return null;
  return { track, mod, key: `${track.slug}/${mod.slug}` };
});

const isCompleted = computed(() => (currentModule.value ? completed.value.has(currentModule.value.key) : false));

const trackProgress = computed(() => {
  if (!currentModule.value) return { done: 0, total: 0 };
  const t = currentModule.value.track;
  const done = t.modules.filter((m) => completed.value.has(`${t.slug}/${m.slug}`)).length;
  return { done, total: t.modules.length };
});

function toggleComplete() {
  if (!currentModule.value) return;
  loadCompleted();
  const next = new Set(completed.value);
  if (next.has(currentModule.value.key)) {
    next.delete(currentModule.value.key);
  } else {
    next.add(currentModule.value.key);
  }
  completed.value = next;
  saveCompleted();
}

onMounted(loadCompleted);
watch(() => route.path, loadCompleted);
</script>

<template>
  <div v-if="currentModule" class="sdh-complete-bar">
    <div class="sdh-complete-info">
      <span class="sdh-complete-track">
        Track {{ String(currentModule.track.number).padStart(2, '0') }} Progress:
        <strong>{{ trackProgress.done }} / {{ trackProgress.total }}</strong>
      </span>
      <a class="sdh-complete-link" href="/roadmap">View Skill Roadmap →</a>
    </div>

    <button
      type="button"
      class="sdh-complete-btn"
      :class="{ done: isCompleted }"
      @click="toggleComplete"
    >
      <span v-if="isCompleted">✓ Completed</span>
      <span v-else>○ Mark as Completed</span>
    </button>
  </div>
</template>

<style scoped>
.sdh-complete-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 28px 0 18px;
  padding: 14px 18px;
  border-radius: 10px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
}

.sdh-complete-info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: 0.88rem;
  color: var(--vp-c-text-2);
}

.sdh-complete-info strong {
  color: var(--vp-c-text-1);
}

.sdh-complete-link {
  color: var(--vp-c-brand-1);
  font-weight: 600;
  text-decoration: none;
}

.sdh-complete-link:hover {
  text-decoration: underline;
}

.sdh-complete-btn {
  padding: 8px 16px;
  border-radius: 8px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
}

.sdh-complete-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.sdh-complete-btn.done {
  background: rgba(52, 211, 153, 0.14);
  border-color: rgba(52, 211, 153, 0.55);
  color: #34d399;
}
</style>
