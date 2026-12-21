import { ref } from 'vue';

const hideSidebar = ref(false);
const hideOutline = ref(false);
const hideNavbar = ref(false);
const quickMode = ref(false);
const isFullscreen = ref(false);

let initialized = false;

export function syncLayoutClasses(isModulePage: boolean) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('sdh-hide-sidebar', hideSidebar.value);
  root.classList.toggle('sdh-hide-outline', hideOutline.value);
  root.classList.toggle('sdh-hide-navbar', hideNavbar.value);
  root.classList.toggle('sdh-quick-mode', quickMode.value && isModulePage);
}

function savePrefs() {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem('sdh_hide_sidebar', String(hideSidebar.value));
  localStorage.setItem('sdh_hide_outline', String(hideOutline.value));
  localStorage.setItem('sdh_quick_mode', String(quickMode.value));
}

export function initLayoutPrefs(isModulePage: () => boolean) {
  if (typeof window === 'undefined' || initialized) return;
  initialized = true;

  hideSidebar.value = localStorage.getItem('sdh_hide_sidebar') === 'true';
  hideOutline.value = localStorage.getItem('sdh_hide_outline') === 'true';
  quickMode.value = localStorage.getItem('sdh_quick_mode') === 'true';
  syncLayoutClasses(isModulePage());

  document.addEventListener('fullscreenchange', () => {
    isFullscreen.value = Boolean(document.fullscreenElement);
  });

  document.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape' && hideNavbar.value) {
      hideNavbar.value = false;
      syncLayoutClasses(isModulePage());
    }
  });
}

export function useLayoutPrefs(isModulePage: () => boolean) {
  const toggleSidebar = () => {
    hideSidebar.value = !hideSidebar.value;
    syncLayoutClasses(isModulePage());
    savePrefs();
  };

  const toggleOutline = () => {
    hideOutline.value = !hideOutline.value;
    syncLayoutClasses(isModulePage());
    savePrefs();
  };

  const toggleNavbar = () => {
    hideNavbar.value = !hideNavbar.value;
    syncLayoutClasses(isModulePage());
  };

  const toggleQuickMode = () => {
    quickMode.value = !quickMode.value;
    syncLayoutClasses(isModulePage());
    savePrefs();
  };

  const toggleFullscreen = async () => {
    if (typeof document === 'undefined') return;
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        isFullscreen.value = true;
      } else {
        await document.exitFullscreen();
        isFullscreen.value = false;
      }
    } catch {
      // Ignore if browser blocks fullscreen
    }
  };

  return {
    hideSidebar,
    hideOutline,
    hideNavbar,
    quickMode,
    isFullscreen,
    toggleSidebar,
    toggleOutline,
    toggleNavbar,
    toggleQuickMode,
    toggleFullscreen,
  };
}
