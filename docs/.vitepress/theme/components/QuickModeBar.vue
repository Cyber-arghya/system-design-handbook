<script setup lang="ts">
import { ref, onMounted, computed, watch } from 'vue';
import { useData, useRoute } from 'vitepress';

const { frontmatter } = useData();
const route = useRoute();

const hideSidebar = ref(false);
const hideOutline = ref(false);
const quickMode = ref(false);

const isModulePage = computed(() => {
  const p = route.path;
  return p.includes('/track-') && !p.endsWith('/') && !p.endsWith('/index');
});

const isFocusMode = computed(() => hideSidebar.value && hideOutline.value);

function syncClasses() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('sdh-hide-sidebar', hideSidebar.value);
  root.classList.toggle('sdh-hide-outline', hideOutline.value);
  root.classList.toggle('sdh-quick-mode', quickMode.value && isModulePage.value);
}

function savePrefs() {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem('sdh_hide_sidebar', String(hideSidebar.value));
  localStorage.setItem('sdh_hide_outline', String(hideOutline.value));
  localStorage.setItem('sdh_quick_mode', String(quickMode.value));
}

function toggleSidebar() {
  hideSidebar.value = !hideSidebar.value;
  syncClasses();
  savePrefs();
}

function toggleOutline() {
  hideOutline.value = !hideOutline.value;
  syncClasses();
  savePrefs();
}

function toggleFocus() {
  const next = !isFocusMode.value;
  hideSidebar.value = next;
  hideOutline.value = next;
  syncClasses();
  savePrefs();
}

function toggleQuickMode() {
  quickMode.value = !quickMode.value;
  syncClasses();
  savePrefs();
}

onMounted(() => {
  hideSidebar.value = localStorage.getItem('sdh_hide_sidebar') === 'true';
  hideOutline.value = localStorage.getItem('sdh_hide_outline') === 'true';
  quickMode.value = localStorage.getItem('sdh_quick_mode') === 'true';
  syncClasses();
});

watch(() => route.path, () => syncClasses());
</script>

<template>
  <div v-if="frontmatter.layout !== 'home'" class="sdh-topbar">
    <div class="sdh-topbar-group">
      <button
        type="button"
        class="sdh-topbtn"
        :class="{ active: !hideSidebar }"
        title="Hide or show left track sidebar"
        @click="toggleSidebar"
      >
        {{ hideSidebar ? 'Show Sidebar' : 'Hide Sidebar' }}
      </button>
      <button
        type="button"
        class="sdh-topbtn"
        :class="{ active: !hideOutline }"
        title="Hide or show right 'On this page' outline"
        @click="toggleOutline"
      >
        {{ hideOutline ? 'Show Outline' : 'Hide Outline' }}
      </button>
      <button
        type="button"
        class="sdh-topbtn"
        :class="{ active: isFocusMode }"
        title="Hide both sidebars for full-width reading & diagrams"
        @click="toggleFocus"
      >
        {{ isFocusMode ? 'Exit Focus Mode' : 'Focus Mode' }}
      </button>
    </div>

    <div v-if="isModulePage" class="sdh-topbar-group">
      <button
        type="button"
        class="sdh-topbtn"
        :class="{ active: quickMode }"
        title="Show only Core Intuition, Diagram, Trade-offs & Cheat Sheet"
        @click="toggleQuickMode"
      >
        {{ quickMode ? '5-Min Interview Mode: ON' : '5-Min Interview Mode' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.sdh-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 18px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
}

.sdh-topbar-group {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.sdh-topbtn {
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
}

.sdh-topbtn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.sdh-topbtn.active {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
}
</style>
