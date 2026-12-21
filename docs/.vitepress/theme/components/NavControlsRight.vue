<script setup lang="ts">
import { computed } from 'vue';
import { useData, useRoute } from 'vitepress';
import { useLayoutPrefs } from '../composables/useLayoutPrefs';

const { frontmatter } = useData();
const route = useRoute();

const isModulePage = computed(() => {
  const p = route.path;
  return p.includes('/track-') && !p.endsWith('/') && !p.endsWith('/index');
});

const showControls = computed(() => frontmatter.value.layout !== 'home');
const {
  hideOutline,
  hideNavbar,
  quickMode,
  isFullscreen,
  toggleOutline,
  toggleNavbar,
  toggleQuickMode,
  toggleFullscreen,
} = useLayoutPrefs(() => isModulePage.value);
</script>

<template>
  <div v-if="showControls" class="sdh-nav-right-group">
    <!-- 5-Min Interview Mode (only on module pages) -->
    <button
      v-if="isModulePage"
      type="button"
      class="sdh-nav-icon-btn"
      :class="{ active: quickMode }"
      title="5-Min Interview Mode (Intuition, Diagram, Trade-offs & Cheat Sheet)"
      aria-label="Toggle 5-Min Interview Mode"
      @click="toggleQuickMode"
    >
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
        <path d="M9.2 1.5L3.5 9h4.2l-1 5.5L12.5 7H8.3l.9-5.5z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
      </svg>
    </button>

    <!-- Right Outline ("On this page") toggle -->
    <button
      type="button"
      class="sdh-nav-icon-btn sdh-desktop-only"
      :class="{ active: !hideOutline }"
      title="Toggle 'On this page' Outline"
      aria-label="Toggle Right Outline"
      @click="toggleOutline"
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
        <rect x="1.5" y="2.5" width="13" height="11" rx="1.8" stroke="currentColor" stroke-width="1.3" />
        <rect x="9.8" y="3.2" width="4" height="9.6" rx="0.8" fill="currentColor" opacity="0.85" />
      </svg>
    </button>

    <!-- Hide Top Navbar toggle -->
    <button
      type="button"
      class="sdh-nav-icon-btn sdh-desktop-only"
      :class="{ active: hideNavbar }"
      title="Hide Top Navbar (Esc to restore)"
      aria-label="Hide Top Navbar"
      @click="toggleNavbar"
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
        <rect x="1.5" y="2.5" width="13" height="11" rx="1.8" stroke="currentColor" stroke-width="1.3" />
        <rect x="2.2" y="3.2" width="11.6" height="2.8" rx="0.6" fill="currentColor" opacity="0.85" />
      </svg>
    </button>

    <!-- Fullscreen toggle (Esc exits) -->
    <button
      type="button"
      class="sdh-nav-icon-btn sdh-desktop-only"
      :class="{ active: isFullscreen }"
      title="Fullscreen Mode (Esc to exit)"
      aria-label="Toggle Fullscreen"
      @click="toggleFullscreen"
    >
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
        <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  </div>

  <!-- Tiny restore pill shown ONLY when navbar is hidden -->
  <Teleport to="body">
    <button
      v-if="hideNavbar"
      type="button"
      class="sdh-restore-nav"
      title="Show Navbar (or press Esc)"
      @click="toggleNavbar"
    >
      Show Navbar (Esc)
    </button>
  </Teleport>
</template>
