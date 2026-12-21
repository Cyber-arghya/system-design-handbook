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
  <div v-if="frontmatter.layout !== 'home'" class="sdh-float-dock">
    <button
      type="button"
      class="sdh-topbtn"
      :class="{ active: !hideSidebar }"
      title="Hide or show left track sidebar"
      @click="toggleSidebar"
    >
      {{ hideSidebar ? '◧ +Sidebar' : '◧ Sidebar' }}
    </button>
    <button
      type="button"
      class="sdh-topbtn"
      :class="{ active: !hideOutline }"
      title="Hide or show right 'On this page' outline"
      @click="toggleOutline"
    >
      {{ hideOutline ? '◨ +Outline' : '◨ Outline' }}
    </button>
    <button
      type="button"
      class="sdh-topbtn"
      :class="{ active: isFocusMode }"
      title="Hide both sidebars for full-width reading & diagrams"
      @click="toggleFocus"
    >
      {{ isFocusMode ? '✕ Exit Focus' : '⛶ Focus' }}
    </button>
    <button
      v-if="isModulePage"
      type="button"
      class="sdh-topbtn"
      :class="{ active: quickMode }"
      title="Show only Core Intuition, Diagram, Trade-offs & Cheat Sheet"
      @click="toggleQuickMode"
    >
      {{ quickMode ? '⚡ 5-Min: ON' : '⚡ 5-Min' }}
    </button>
  </div>
</template>

<style scoped>
.sdh-float-dock {
  position: fixed;
  bottom: 18px;
  right: 20px;
  z-index: 60;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 999px;
  border: 1px solid var(--vp-c-divider);
  background: rgba(20, 22, 30, 0.86);
  backdrop-filter: blur(10px);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
}

.sdh-topbtn {
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--vp-c-text-2);
  font-size: 0.76rem;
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

@media (max-width: 768px) {
  .sdh-float-dock {
    bottom: 12px;
    right: 12px;
    left: 12px;
    justify-content: center;
  }
}
</style>
