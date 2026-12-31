<template>
  <div
    v-if="modelValue"
    ref="overlayRef"
    class="modal-overlay"
    tabindex="-1"
    :style="{ zIndex: modalZIndex }"
    @click.self="handleClose"
    role="dialog"
    aria-modal="true"
    aria-labelledby="modal-title"
  >
    <div class="modal-card">
      <header class="modal-header">
        <h2 id="modal-title" class="modal-title">
          {{ isFirstUser ? 'Create First Account' : (activeTab === 'login' ? `Log In to ${APP_NAME}` : 'Create Account') }}
        </h2>
        <button type="button" class="close-btn" :disabled="isSubmitting" @click="handleClose" aria-label="Close modal">
          <UiIcon name="close" />
        </button>
      </header>

      <!-- First-User Setup Banner -->
      <div v-if="isFirstUser" class="first-user-banner" role="status">
        <strong>Initial Setup:</strong> No user accounts exist yet. Create your administrator account to get started.
      </div>

      <!-- Tab Switcher (hidden or disabled if first-user to guide setup) -->
      <div v-if="!isFirstUser" class="tab-switcher">
        <button
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'login' }"
          :disabled="isSubmitting"
          @click="switchTab('login')"
        >
          Log In
        </button>
        <button
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'register' }"
          :disabled="isSubmitting"
          @click="switchTab('register')"
        >
          Register
        </button>
      </div>

      <!-- Error Message Banner -->
      <div v-if="errorMessage" class="error-banner" role="alert">
        {{ errorMessage }}
      </div>

      <!-- Login Form -->
      <form v-if="activeTab === 'login'" @submit.prevent="handleLogin" class="auth-form">
        <div class="form-group">
          <label for="login-username">Username</label>
          <input
            id="login-username"
            v-model="loginUsername"
            type="text"
            required
            autocomplete="username"
            placeholder="Username"
            :disabled="isSubmitting"
            class="form-input"
          />
        </div>

        <div class="form-group">
          <label for="login-password">Password</label>
          <input
            id="login-password"
            v-model="loginPassword"
            type="password"
            required
            autocomplete="current-password"
            placeholder="Password"
            :disabled="isSubmitting"
            class="form-input"
          />
        </div>

        <div class="form-actions">
          <button type="submit" class="submit-btn primary" :disabled="isSubmitting">
            <span v-if="isSubmitting">Signing in...</span>
            <span v-else>Log In</span>
          </button>
        </div>
      </form>

      <!-- Register Form -->
      <form v-else @submit.prevent="handleRegister" class="auth-form">
        <div class="form-group">
          <label for="reg-username">Username</label>
          <input
            id="reg-username"
            v-model="regUsername"
            type="text"
            required
            autocomplete="username"
            placeholder="e.g. admin"
            :disabled="isSubmitting"
            class="form-input"
          />
          <span class="field-hint">3-32 characters: lowercase letters, numbers, _, -</span>
        </div>

        <div class="form-group">
          <label for="reg-displayName">Display Name</label>
          <input
            id="reg-displayName"
            v-model="regDisplayName"
            type="text"
            required
            autocomplete="name"
            placeholder="e.g. Administrator"
            :disabled="isSubmitting"
            class="form-input"
          />
        </div>

        <div class="form-group">
          <label for="reg-email">Email Address</label>
          <input
            id="reg-email"
            v-model="regEmail"
            type="email"
            required
            autocomplete="email"
            placeholder="user@example.com"
            :disabled="isSubmitting"
            class="form-input"
          />
        </div>

        <div class="form-group">
          <label for="reg-password">Password</label>
          <input
            id="reg-password"
            v-model="regPassword"
            type="password"
            required
            autocomplete="new-password"
            placeholder="At least 8 characters"
            :disabled="isSubmitting"
            class="form-input"
          />
        </div>

        <div class="form-actions">
          <button type="submit" class="submit-btn primary" :disabled="isSubmitting">
            <span v-if="isSubmitting">Creating account...</span>
            <span v-else>{{ isFirstUser ? 'Create Administrator Account' : 'Register' }}</span>
          </button>
        </div>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { APP_NAME } from '../../../shared/brand.ts';
import { ref, watch } from 'vue';
import UiIcon from './UiIcon.vue';
import { useAuth } from '../composables/useAuth';
import { useModalLayer } from '../composables/useModalLayer';

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    initialTab?: 'login' | 'register';
  }>(),
  {
    initialTab: 'login',
  }
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'success'): void;
}>();

const { authError, isFirstUser, login, register, clearError } = useAuth();

const activeTab = ref<'login' | 'register'>('login');
const errorMessage = ref<string | null>(null);
const isSubmitting = ref(false);
const overlayRef = ref<HTMLElement | null>(null);

const { zIndex: modalZIndex } = useModalLayer({
  open: () => props.modelValue,
  containerRef: overlayRef,
  onEscape(event) {
    event.stopPropagation();
    event.preventDefault();
    handleClose();
  },
});

// Login fields
const loginUsername = ref('');
const loginPassword = ref('');

// Register fields
const regUsername = ref('');
const regDisplayName = ref('');
const regEmail = ref('');
const regPassword = ref('');

// Synchronize tab with props and first-user status
watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      clearError();
      errorMessage.value = null;
      isSubmitting.value = false;
      if (isFirstUser.value) {
        activeTab.value = 'register';
      } else {
        activeTab.value = props.initialTab || 'login';
      }
    }
  },
  { immediate: true }
);

watch(
  () => isFirstUser.value,
  (firstUser) => {
    if (firstUser) {
      activeTab.value = 'register';
    }
  }
);

watch(authError, (err) => {
  if (err) errorMessage.value = err;
});

function switchTab(tab: 'login' | 'register') {
  activeTab.value = tab;
  errorMessage.value = null;
  clearError();
}

function handleClose() {
  if (isSubmitting.value) return;
  emit('update:modelValue', false);
}

async function handleLogin() {
  if (isSubmitting.value) return;
  errorMessage.value = null;
  const username = loginUsername.value.trim();
  const password = loginPassword.value;

  if (!username || !password) {
    errorMessage.value = 'Please enter both username and password.';
    return;
  }

  isSubmitting.value = true;
  try {
    const result = await login(username, password);
    if (result.success) {
      loginPassword.value = '';
      emit('success');
      emit('update:modelValue', false);
    } else {
      errorMessage.value = result.error || 'Invalid username or password';
    }
  } finally {
    isSubmitting.value = false;
  }
}

async function handleRegister() {
  if (isSubmitting.value) return;
  errorMessage.value = null;
  const username = regUsername.value.trim().toLowerCase();
  const displayName = regDisplayName.value.trim();
  const email = regEmail.value.trim();
  const password = regPassword.value;

  // Client validation
  if (!/^[a-z0-9_\-]{3,32}$/.test(username)) {
    errorMessage.value = 'Username must be 3-32 characters containing only letters, numbers, _, -';
    return;
  }
  if (!displayName || displayName.length > 64) {
    errorMessage.value = 'Display name must be between 1 and 64 characters';
    return;
  }
  if (!email || !email.includes('@')) {
    errorMessage.value = 'Please provide a valid email address';
    return;
  }
  if (password.length < 8 || password.length > 128) {
    errorMessage.value = 'Password must be between 8 and 128 characters';
    return;
  }

  isSubmitting.value = true;
  try {
    const result = await register({
      username,
      displayName,
      email,
      password,
    });

    if (result.success) {
      regPassword.value = '';
      emit('success');
      emit('update:modelValue', false);
    } else {
      errorMessage.value = result.error || 'Registration failed';
    }
  } finally {
    isSubmitting.value = false;
  }
}
</script>

<style scoped>
.modal-overlay {
  will-change: opacity;
  contain: paint;
  animation: overlay-in var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing);
}

.modal-card {
  max-width: 440px;
  animation: card-in var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing);
}

@keyframes overlay-in {
  from { opacity: 0; }
}

@keyframes card-in {
  from {
    opacity: 0;
    transform: scale(0.96) translateY(8px);
  }
}

.modal-header {
  padding: 20px 16px 12px 24px;
  border-bottom: none;
}

.first-user-banner {
  margin: 6px 24px 12px;
  padding: 12px 14px;
  background-color: var(--md-sys-color-primary-container);
  color: var(--md-sys-color-on-primary-container);
  border-radius: 10px;
  font-size: var(--text-body);
}

.tab-switcher {
  display: flex;
  gap: 4px;
  padding: 4px;
  margin: 4px 24px 0;
  border-radius: 10px;
  background-color: var(--md-sys-color-surface-container-low);
  border: 1px solid var(--md-sys-color-outline-variant);
}

.tab-btn {
  position: relative;
  flex: 1;
  min-height: 40px;
  background: transparent;
  border: none;
  padding: 8px 12px;
  font-size: var(--text-body);
  font-weight: 500;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;
  border-radius: 7px;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              box-shadow var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.tab-btn:hover {
  color: var(--md-sys-color-on-surface);
}

.tab-btn.active {
  background-color: var(--md-sys-color-surface-container);
  color: var(--md-sys-color-on-surface);
  font-weight: 600;
  box-shadow: var(--keep-shadow-rest);
}

.error-banner {
  margin: 14px 24px 0;
  padding: 10px 14px;
  background-color: var(--md-sys-color-error-container);
  color: var(--md-sys-color-on-error-container);
  border-radius: 10px;
  font-size: var(--text-sm);
}

.auth-form {
  padding: 18px 24px 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-group label {
  font-size: var(--text-body);
  font-weight: 500;
  color: var(--md-sys-color-on-surface);
  transition: color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.form-group:focus-within label {
  color: var(--md-sys-color-primary);
}

.form-input {
  min-height: 44px;
  padding: 10px 14px;
  border: 1px solid var(--md-sys-color-outline);
  border-radius: 10px;
  font-size: var(--text-input);
  background-color: var(--md-sys-color-surface-container-low);
  color: var(--md-sys-color-on-surface);
  outline: none;
  transition: border-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              box-shadow var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.form-input:hover {
  border-color: var(--md-sys-color-on-surface);
}

.form-input:focus,
.form-input:focus-visible {
  outline: none;
  background-color: var(--md-sys-color-surface-container);
  border-color: var(--md-sys-color-primary);
  box-shadow: inset 0 0 0 1px var(--md-sys-color-primary);
}

.field-hint {
  font-size: var(--text-sm);
  color: var(--md-sys-color-on-surface-variant);
}

.form-actions {
  margin-top: 6px;
}

.submit-btn {
  width: 100%;
  min-height: 44px;
  padding: 10px 20px;
  border: none;
  border-radius: 10px;
  font-size: var(--text-body);
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              transform var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              opacity var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.submit-btn.primary {
  background-color: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
}

.submit-btn.primary:hover:not(:disabled) {
  background-color: color-mix(in srgb, var(--md-sys-color-primary) 88%, var(--md-sys-color-on-surface));
}

.submit-btn.primary:active:not(:disabled) {
  transform: scale(0.99);
}

.submit-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
