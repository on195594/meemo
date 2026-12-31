<template>
  <div id="emo-app" :class="{ 'has-custom-bg': !!settings.backgroundImageDataUrl }">
    <a class="skip-link" href="#main-content">Skip to content</a>
    <!-- Session Expiration Alert Banner -->
    <div v-if="sessionExpired" class="session-expired-banner" role="alert">
      <div class="banner-content">
        <UiIcon name="alert" class="banner-icon" />
        <span class="banner-text">Your session has expired. Please log in again to continue.</span>
      </div>
      <div class="banner-actions">
        <button type="button" class="banner-btn primary" @click="openLoginModal('login')">
          Log In
        </button>
        <button type="button" class="banner-btn secondary" @click="dismissSessionExpired">
          Dismiss
        </button>
      </div>
    </div>

    <!-- Pending Remote Logout Alert Banner -->
    <div v-else-if="logoutPending" class="session-expired-banner" role="alert">
      <div class="banner-content">
        <UiIcon name="alert" class="banner-icon" />
        <span class="banner-text">Could not reach the server to finish signing out. Retry once you are back online.</span>
      </div>
      <div class="banner-actions">
        <button type="button" class="banner-btn primary" @click="handleLogout">
          Retry Sign Out
        </button>
      </div>
    </div>

    <!-- Main Navigation Header -->
    <header class="app-nav" :class="{ 'is-scrolled': isScrolled, 'is-guest': !isAuthenticated && route.path === '/' }">
      <div class="nav-container">
        <button
          v-if="showSidebar"
          ref="menuBtnRef"
          type="button"
          class="header-icon-btn menu-btn"
          aria-label="Main menu"
          title="Main menu"
          :aria-expanded="isMobileNav ? mobileNavOpen : sidebarExpanded"
          @click="toggleSidebar"
        >
          <UiIcon name="menu" />
        </button>
        <router-link to="/" class="brand-logo" :title="`${APP_NAME} Home`">
          <svg class="logo-mark" width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true">
            <rect width="28" height="28" rx="8" fill="var(--md-sys-color-primary)" />
            <path d="M8.5 7.5h7.5l4.5 4.5v8.5a1.5 1.5 0 0 1-1.5 1.5h-10.5a1.5 1.5 0 0 1-1.5-1.5v-11.5a1.5 1.5 0 0 1 1.5-1.5z" fill="var(--md-sys-color-on-primary)" />
            <path d="M16 7.5v3.5a1 1 0 0 0 1 1h3.5" fill="var(--md-sys-color-primary-container)" />
            <path d="M10.5 14.75h7M10.5 17.75h4.5" stroke="var(--md-sys-color-primary)" stroke-width="1.6" stroke-linecap="round" />
          </svg>
          <span class="logo-text">{{ settings.title || APP_NAME }}</span>
        </router-link>

        <!-- Center: Header Global Sticky Search Bar -->
        <div v-if="isAuthenticated" class="header-search-wrapper">
          <div class="header-search-box" :class="{ focused: isSearchFocused }">
            <UiIcon name="search" class="header-search-icon" />
            <input
              ref="headerSearchInputRef"
              v-model="headerSearchQuery"
              type="search"
              class="header-search-input"
              :placeholder="isMobileNav ? 'Search' : 'Search notes or #tags'"
              aria-label="Search notes"
              @focus="isSearchFocused = true"
              @blur="isSearchFocused = false"
              @input="handleHeaderSearchInput"
              @keydown.enter.prevent="handleHeaderSearchSubmit"
              @keydown.esc="handleHeaderSearchClear"
            />
            <button
              v-if="headerSearchQuery"
              type="button"
              class="header-search-clear"
              @click="handleHeaderSearchClear"
              title="Clear search"
              aria-label="Clear search"
            >
              <UiIcon name="close" />
            </button>
            <span v-else class="header-search-shortcut" title="Press Ctrl+K or / to search">
              <kbd>/</kbd>
            </span>
          </div>
        </div>

        <div class="nav-right">
          <button
            v-if="showSidebar"
            type="button"
            class="header-icon-btn view-toggle-btn"
            :title="viewMode === 'grid' ? 'List view' : 'Grid view'"
            :aria-label="viewMode === 'grid' ? 'List view' : 'Grid view'"
            @click="toggleViewMode"
          >
            <UiIcon :name="viewMode === 'grid' ? 'list' : 'grid'" />
          </button>
          <button
            type="button"
            class="header-icon-btn theme-toggle-btn"
            :class="{ 'has-drawer-copy': showSidebar }"
            @click="cycleTheme"
            :title="themeTitle"
            :aria-label="themeTitle"
          >
            <UiIcon :name="themeIcon" />
          </button>

          <div class="nav-auth">
            <!-- Authenticated User Profile Dropdown -->
            <div v-if="isAuthenticated && user" class="user-menu-wrapper">
              <ActionMenu ref="userMenuRef" v-model:open="showUserMenu" class="user-profile-btn" :label="`Account options for ${user.displayName || user.username}`">
                <template #trigger><span class="user-avatar">{{ userAvatarInitial }}</span></template>
                <div role="none">
                  <div class="dropdown-header">
                    <span class="header-name">{{ user.displayName }}</span>
                    <span class="header-username">@{{ user.username }}</span>
                  </div>
                  <hr class="dropdown-divider" role="separator" />
                  <button type="button" role="menuitem" tabindex="-1" class="dropdown-item" @click="openSettings">Settings</button>
                  <button type="button" role="menuitem" tabindex="-1" class="dropdown-item" @click="openCheatsheet">Cheatsheet</button>
                  <router-link :to="`/public/${user.username}`" role="menuitem" tabindex="-1" class="dropdown-item" @click="closeUserMenu()">Public Feed</router-link>
                  <a :href="`/api/rss/${user.username}`" target="_blank" rel="noopener" role="menuitem" tabindex="-1" class="dropdown-item" @click="closeUserMenu()">RSS Feed</a>
                  <hr class="dropdown-divider" role="separator" />
                  <button type="button" role="menuitem" tabindex="-1" class="dropdown-item" @click="openImport">Import</button>
                  <a href="/api/export" :download="EXPORT_FILENAME" role="menuitem" tabindex="-1" class="dropdown-item" @click="closeUserMenu()">Export</a>
                  <hr class="dropdown-divider" role="separator" />
                  <button type="button" role="menuitem" tabindex="-1" class="dropdown-item logout-btn menu-danger" @click="handleLogout">Log Out</button>
                </div>
              </ActionMenu>
            </div>

          <!-- Unauthenticated Action Buttons -->
          <div v-else class="auth-buttons">
            <button
              v-if="isFirstUser"
              type="button"
              class="btn-auth setup-btn"
              @click="openLoginModal('register')"
            >
              Initial Setup
            </button>
            <button
              v-else
              type="button"
              class="btn-auth login-btn"
              @click="openLoginModal('login')"
            >
              Log In
            </button>
          </div>
        </div>
      </div>
    </div>
  </header>

    <div class="app-body">
      <AppSidebar
        v-if="showSidebar"
        :expanded="sidebarExpanded"
        :mobile-open="mobileNavOpen"
        :theme-icon="themeIcon"
        :theme-name="themeName"
        :theme-title="themeTitle"
        @close="closeMobileNav"
        @cycle-theme="cycleTheme"
      />
      <div id="main-content" tabindex="-1">
        <router-view />
      </div>
    </div>

    <!-- Modals -->
    <LoginModal
      v-if="showAuthModal"
      v-model="showAuthModal"
      :initial-tab="authModalTab"
      @success="onAuthSuccess"
    />

    <SettingsModal
      v-if="showSettingsModal"
      v-model="showSettingsModal"
    />

    <ImportModal
      v-if="showImportModal"
      v-model="showImportModal"
      @imported="handleImportFinished"
    />

    <CheatsheetModal
      v-if="showCheatsheetModal"
      v-model="showCheatsheetModal"
    />
  </div>
</template>

<script setup lang="ts">
import { APP_NAME, EXPORT_FILENAME } from '../../shared/brand.ts';
import { ref, computed, onMounted, onUnmounted, provide, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useAuth, hasSessionHint } from './composables/useAuth';
import { useSettings, type ThemeMode, getStoredTheme, setStoredTheme } from './composables/useSettings';
import UiIcon from './components/UiIcon.vue';
import ActionMenu from './components/ActionMenu.vue';
import AppSidebar from './components/AppSidebar.vue';
import LoginModal from './components/LoginModal.vue';
import SettingsModal from './components/SettingsModal.vue';
import ImportModal from './components/ImportModal.vue';
import CheatsheetModal from './components/CheatsheetModal.vue';
import { hasOpenModal } from './composables/useModalLayer';

const router = useRouter();
const route = useRoute();


const headerSearchQuery = ref('');
const isSearchFocused = ref(false);
const headerSearchInputRef = ref<HTMLInputElement | null>(null);
let headerSearchTimer: number | null = null;

watch(() => route.query.q, (newVal) => {
  const query = typeof newVal === 'string' ? newVal : '';
  if (headerSearchQuery.value !== query) {
    headerSearchQuery.value = query;
  }
}, { immediate: true });

function handleHeaderSearchInput() {
  if (headerSearchTimer) clearTimeout(headerSearchTimer);
  headerSearchTimer = window.setTimeout(() => {
    executeHeaderSearch();
  }, 300);
}

function handleHeaderSearchSubmit() {
  if (headerSearchTimer) clearTimeout(headerSearchTimer);
  executeHeaderSearch();
}

function executeHeaderSearch() {
  const q = headerSearchQuery.value.trim();
  const query = { ...route.query, q: q || undefined, tag: q ? undefined : route.query.tag };
  if (route.path !== '/') {
    router.push({ path: '/', query });
  } else {
    router.replace({ query });
  }
}

function handleHeaderSearchClear() {
  if (headerSearchTimer) clearTimeout(headerSearchTimer);
  headerSearchQuery.value = '';
  const query = { ...route.query };
  delete query.q;
  router.replace({ query });
  headerSearchInputRef.value?.focus();
}

function readPref(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writePref(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable: keep in-memory only */ }
}

// shortcut: layout prefs live in this browser only; move into settings if cross-device sync is wanted.
const sidebarExpanded = ref(readPref('meemo_sidebar_expanded') !== '0');
const mobileNavOpen = ref(false);
const viewMode = ref<'grid' | 'list'>(readPref('meemo_view_mode') === 'list' ? 'list' : 'grid');
provide('viewMode', viewMode);

const mobileQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 767px)') : null;
const isMobileNav = ref(!!mobileQuery?.matches);
function syncMobileNav() {
  isMobileNav.value = !!mobileQuery?.matches;
  if (!isMobileNav.value) mobileNavOpen.value = false;
}

const showSidebar = computed(() => isAuthenticated.value && route.path === '/');

function toggleSidebar() {
  if (isMobileNav.value) {
    mobileNavOpen.value = !mobileNavOpen.value;
  } else {
    sidebarExpanded.value = !sidebarExpanded.value;
    writePref('meemo_sidebar_expanded', sidebarExpanded.value ? '1' : '0');
  }
}

const menuBtnRef = ref<HTMLButtonElement | null>(null);
function closeMobileNav() {
  if (!mobileNavOpen.value) return;
  mobileNavOpen.value = false;
  menuBtnRef.value?.focus();
}

function toggleViewMode() {
  viewMode.value = viewMode.value === 'grid' ? 'list' : 'grid';
  writePref('meemo_view_mode', viewMode.value);
}

function handleGlobalKeydown(e: KeyboardEvent) {
  if (hasOpenModal()) return;
  if (e.key === 'Escape' && mobileNavOpen.value) {
    closeMobileNav();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    headerSearchInputRef.value?.focus();
    headerSearchInputRef.value?.select();
  } else if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)) {
    e.preventDefault();
    headerSearchInputRef.value?.focus();
    headerSearchInputRef.value?.select();
  }
}

const showSettingsModal = ref(false);
const showImportModal = ref(false);
const showCheatsheetModal = ref(false);

const {
  user,
  isAuthenticated,
  sessionExpired,
  logoutPending,
  isFirstUser,
  init,
  logout,
  dismissSessionExpired,
} = useAuth();

const { settings, hasLoaded: settingsLoaded, loadSettings, saveSettings } = useSettings();

const currentTheme = ref<ThemeMode>(getStoredTheme());

watch(() => settings.value.theme, (newTheme) => {
  if (newTheme && newTheme !== currentTheme.value) {
    currentTheme.value = newTheme;
    setStoredTheme(newTheme);
  }
});

const themeIcon = computed(() => currentTheme.value === 'dark' ? 'moon' : currentTheme.value === 'light' ? 'sun' : 'system');
const themeName = computed(() => currentTheme.value === 'dark' ? 'Dark' : currentTheme.value === 'light' ? 'Light' : 'Auto');

const themeTitle = computed(() => {
  if (currentTheme.value === 'dark') return 'Theme: Dark (click to switch to Light)';
  if (currentTheme.value === 'light') return 'Theme: Light (click to switch to Auto)';
  return 'Theme: Auto (click to switch to Dark)';
});

const THEME_CYCLE: Record<ThemeMode, ThemeMode> = {
  auto: 'dark',
  dark: 'light',
  light: 'auto',
};

function cycleTheme() {
  const nextTheme = THEME_CYCLE[currentTheme.value] || 'dark';
  currentTheme.value = nextTheme;
  setStoredTheme(nextTheme);
  if (isAuthenticated.value) {
    saveSettings({ theme: nextTheme });
  }
}

const showAuthModal = ref(false);
const authModalTab = ref<'login' | 'register'>('login');
const showUserMenu = ref(false);
const userMenuRef = ref<InstanceType<typeof ActionMenu> | null>(null);

function openLoginModal(tab: 'login' | 'register' = 'login') {
  authModalTab.value = isFirstUser.value ? 'register' : tab;
  showAuthModal.value = true;
  showUserMenu.value = false;
}

function openSettings() {
  closeUserMenu();
  showSettingsModal.value = true;
}

function openImport() {
  closeUserMenu();
  showImportModal.value = true;
}

function openCheatsheet() {
  closeUserMenu();
  showCheatsheetModal.value = true;
}

const userAvatarInitial = computed(() => {
  if (!user.value) return '?';
  const name = user.value.displayName || user.value.username;
  return name ? name.charAt(0).toUpperCase() : '?';
});

provide('openAuthModal', openLoginModal);

function closeUserMenu() {
  showUserMenu.value = false;
  userMenuRef.value?.close(false);
}

function onAuthSuccess() {
  showAuthModal.value = false;
  showUserMenu.value = false;
}

function handleImportFinished() {
  // Keep ImportModal open so the user sees the completion banner and closes via Done.
  window.dispatchEvent(new CustomEvent('emo:imported'));
}

async function handleLogout() {
  closeUserMenu();
  await logout();
}

watch(() => user.value?.id, (id) => {
  if (id && !settingsLoaded.value) {
    loadSettings();
  }
});

const isScrolled = ref(false);
function syncScrollState() {
  isScrolled.value = typeof window !== 'undefined' && window.scrollY > 4;
}

onMounted(() => {
  init();
  if (isAuthenticated.value || hasSessionHint()) {
    loadSettings();
  }
  syncScrollState();
  window.addEventListener('scroll', syncScrollState, { passive: true });
  window.addEventListener('keydown', handleGlobalKeydown);
  mobileQuery?.addEventListener('change', syncMobileNav);
});

onUnmounted(() => {
  window.removeEventListener('scroll', syncScrollState);
  window.removeEventListener('keydown', handleGlobalKeydown);
  mobileQuery?.removeEventListener('change', syncMobileNav);
  if (headerSearchTimer) clearTimeout(headerSearchTimer);
});
</script>

<style>
* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

button,
input,
textarea,
select {
  font: inherit;
}

:where(a, button, input, textarea, select, [tabindex]):focus-visible {
  outline: 2px solid var(--md-sys-color-primary);
  outline-offset: 3px;
}

::selection {
  background: var(--md-sys-color-primary-container);
  color: var(--md-sys-color-on-primary-container);
}

input,
textarea {
  caret-color: var(--md-sys-color-primary);
}

.skip-link {
  position: fixed;
  top: 0.5rem;
  left: 0.5rem;
  z-index: 2000;
  transform: translateY(-150%);
  padding: 0.75rem 1rem;
  border-radius: var(--md-sys-shape-corner-sm);
  background: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
}

.skip-link:focus {
  transform: translateY(0);
}

img,
video {
  max-width: 100%;
  height: auto;
}

.session-expired-banner {
  background: var(--md-sys-color-error-container);
  color: var(--md-sys-color-on-error-container);
  border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-error) 24%, transparent);
  padding: 0.625rem 1.5rem;
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem;
  font-size: var(--text-body);
}

.banner-content,
.banner-actions {
  display: flex;
  align-items: center;
  gap: 0.625rem;
}

.banner-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.banner-btn {
  min-height: 40px;
  padding: 0.45rem 1rem;
  border-radius: var(--md-sys-shape-corner-sm);
  font-size: var(--text-body);
  font-weight: 600;
  cursor: pointer;
  border: none;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              opacity var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.banner-btn.primary {
  background: var(--md-sys-color-error);
  color: var(--md-sys-color-on-error);
}

.banner-btn.secondary {
  background: transparent;
  color: inherit;
}

.banner-btn.secondary:hover {
  background: var(--md-sys-state-hover);
}

.app-nav {
  background-color: color-mix(in srgb, var(--md-sys-color-surface) 90%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-bottom: 1px solid var(--md-sys-color-outline-variant);
  position: sticky;
  top: 0;
  z-index: 100;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              border-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              box-shadow var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

/* Guest opening view bleeds to y = 0 behind a borderless header until scrolled */
.app-nav.is-guest:not(.is-scrolled) {
  background-color: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  border-bottom-color: transparent;
}

.app-nav.is-scrolled {
  box-shadow: var(--keep-shadow-rest);
}

#emo-app.has-custom-bg .app-nav {
  background-color: color-mix(in srgb, var(--md-sys-color-surface) 92%, transparent);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
}

.nav-container {
  height: 64px;
  padding: 8px 18px 8px 12px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.header-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.header-icon-btn .ui-icon {
  width: 20px;
  height: 20px;
}

.header-icon-btn:hover {
  background-color: var(--md-sys-state-hover);
  color: var(--md-sys-color-on-surface);
}

.header-icon-btn:active {
  background-color: var(--md-sys-state-pressed);
}

.brand-logo {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 20px 4px 4px;
  min-width: 0;
  flex-shrink: 0;
  max-width: 260px;
  text-decoration: none;
  color: var(--md-sys-color-on-surface);
  font-family: var(--md-sys-typescale-font-serif);
  font-size: var(--text-brand);
  font-weight: 700;
  letter-spacing: -0.005em;
  transition: opacity var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.brand-logo:hover {
  opacity: 0.86;
}

.logo-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.logo-mark {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  display: block;
}

.nav-auth {
  display: flex;
  align-items: center;
}

.btn-auth {
  min-height: 40px;
  padding: 0.5rem 1.25rem;
  border-radius: 10px;
  background: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
  font-size: var(--text-body);
  font-weight: 600;
  cursor: pointer;
  border: none;
  transition: transform var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              box-shadow var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.btn-auth:hover {
  transform: translateY(-1px);
  box-shadow: var(--keep-shadow-hover);
}

.user-menu-wrapper {
  position: relative;
  margin-left: 6px;
}

.user-profile-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  background: none;
  border: none;
  border-radius: 10px;
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.user-profile-btn:hover,
.user-profile-btn[aria-expanded="true"] {
  background-color: var(--md-sys-state-hover);
}

.user-avatar {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  background-color: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
  border-radius: 10px;
  font-size: var(--text-body);
  font-weight: 600;
}

.action-menu-panel:has(.dropdown-header) {
  width: 248px;
}

.dropdown-header {
  padding: 0.625rem 1rem;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.header-name {
  overflow-wrap: anywhere;
  font-weight: 600;
  font-size: var(--text-body);
  color: var(--md-sys-color-on-surface);
}

.header-username {
  overflow-wrap: anywhere;
  font-size: var(--text-sm);
  color: var(--md-sys-color-on-surface-variant);
}

.dropdown-divider {
  border: none;
  border-top: 1px solid var(--md-sys-color-outline-variant);
  margin: 0.375rem 0;
}

.dropdown-item {
  display: block;
  min-height: var(--keep-control-size);
  padding: 0.5rem 0.75rem;
  margin: 0 6px;
  width: calc(100% - 12px);
  border-radius: var(--md-sys-shape-corner-sm);
  font-size: var(--text-body);
  color: var(--md-sys-color-on-surface);
  text-decoration: none;
  text-align: left;
  background: none;
  border: none;
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.dropdown-item:hover {
  background-color: var(--md-sys-state-hover);
}

.dropdown-item:active {
  background-color: var(--md-sys-state-pressed);
}

.dropdown-item.logout-btn {
  color: var(--md-sys-color-error);
}

.dropdown-item.logout-btn:hover {
  background-color: var(--md-sys-color-error-container);
  color: var(--md-sys-color-on-error-container);
}

/* Header layout & search bar styles */
.nav-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  margin-left: auto;
  padding-left: 12px;
}

.header-search-wrapper {
  flex: 1;
  min-width: 0;
  max-width: 640px;
}

.header-search-box {
  position: relative;
  display: flex;
  align-items: center;
  height: 44px;
  background-color: var(--md-sys-color-surface-container-high);
  border: 1px solid transparent;
  border-radius: var(--md-sys-shape-corner-md);
  padding: 0 6px 0 4px;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              border-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              box-shadow var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.header-search-box:not(.focused):hover {
  background-color: color-mix(in srgb, var(--md-sys-color-surface-container-high), var(--md-sys-color-on-surface) 4%);
  border-color: var(--md-sys-color-outline-variant);
}

.header-search-box.focused {
  background-color: var(--md-sys-color-surface-container);
  border-color: var(--md-sys-color-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--md-sys-color-primary) 16%, transparent);
}

/* Out-specify UiIcon's scoped size; margin keeps the glyph clear of the border */
.header-search-box .ui-icon.header-search-icon {
  width: 18px;
  height: 18px;
  margin: 0 10px 0 12px;
  color: var(--md-sys-color-on-surface-variant);
  flex-shrink: 0;
}

.header-search-input {
  width: 100%;
  min-width: 0;
  height: 100%;
  border: none;
  background: transparent;
  font-size: var(--text-input);
  color: var(--md-sys-color-on-surface);
}

.header-search-input::-webkit-search-cancel-button {
  display: none;
}

.header-search-input:focus-visible {
  outline: none;
}

.header-search-input::placeholder {
  color: var(--md-sys-color-on-surface-variant);
}

.header-search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  color: var(--md-sys-color-on-surface-variant);
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  cursor: pointer;
  border-radius: var(--md-sys-shape-corner-sm);
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.header-search-clear .ui-icon {
  width: 16px;
  height: 16px;
}

.header-search-clear:hover {
  background: var(--md-sys-state-hover);
  color: var(--md-sys-color-on-surface);
}

.header-search-shortcut {
  flex-shrink: 0;
  margin: 0 0.5rem;
  pointer-events: none;
  display: inline-flex;
}

.header-search-shortcut kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.5rem;
  height: 1.5rem;
  border: 1px solid var(--md-sys-color-outline-variant);
  background: var(--md-sys-color-surface-container);
  color: var(--md-sys-color-on-surface-variant);
  font-family: var(--md-sys-typescale-font);
  font-variant-numeric: tabular-nums;
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1;
  padding: 0 0.375rem;
  border-radius: var(--md-sys-shape-corner-xs);
}

.app-body {
  display: flex;
  align-items: flex-start;
}

#main-content {
  flex: 1;
  min-width: 0;
}

#main-content:focus {
  outline: none;
}

@media (max-width: 767px) {
  .nav-container {
    padding: 8px 12px;
    gap: 4px;
  }

  .brand-logo {
    padding-right: 8px;
  }

  /* The mobile drawer carries its own theme control, leaving room for search. */
  .header-search-shortcut,
  .view-toggle-btn,
  .theme-toggle-btn.has-drawer-copy {
    display: none;
  }

  .nav-right {
    padding-left: 4px;
    gap: 2px;
  }

  .brand-logo:has(+ .header-search-wrapper) {
    display: none;
  }

  .header-search-wrapper {
    margin-left: 2px;
  }

  .user-menu-wrapper {
    margin-left: 2px;
  }
}
</style>
