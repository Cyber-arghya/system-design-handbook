<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { useData, useRoute } from 'vitepress';
import { initLayoutPrefs, syncLayoutClasses, useLayoutPrefs } from '../composables/useLayoutPrefs';

const { frontmatter } = useData();
const route = useRoute();

const isModulePage = computed(() => {
  const p = route.path;
  return p.includes('/track-') && !p.endsWith('/') && !p.endsWith('/index');
});

const showControls = computed(() => frontmatter.value.layout !== 'home');
const { hideSidebar, toggleSidebar } = useLayoutPrefs(() => isModulePage.value);

onMounted(() => initLayoutPrefs(() => isModulePage.value));
watch(() => route.path, () => syncLayoutClasses(isModulePage.value));
</script>

<template>
  <button
    v-if="showControls"
    type="button"
    class="sdh-nav-icon-btn sdh-nav-left"
    :class="{ active: !hideSidebar }"
    title="Toggle Left Sidebar"
    aria-label="Toggle Left Sidebar"
    @click="toggleSidebar"
  >
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.8" stroke="currentColor" stroke-width="1.3" />
      <rect x="2.2" y="3.2" width="4" height="9.6" rx="0.8" fill="currentColor" opacity="0.85" />
    </svg>
  </button>
</template>
