<template>
  <div class="not-found-view">
    <h1>404</h1>
    <p>The requested page or note was not found.</p>
    <router-link to="/" class="home-link">Go to Home</router-link>
  </div>
</template>

<style scoped>
.not-found-view {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  max-width: 460px;
  margin: 64px auto;
  padding: 40px 28px;
  background: var(--md-sys-color-surface-container);
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 20px;
  box-shadow: var(--keep-shadow-rest);
}
h1 {
  font-size: var(--text-display);
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
  color: var(--md-sys-color-primary);
  margin: 0 0 12px;
}
p {
  color: var(--md-sys-color-on-surface-variant);
  font-size: var(--text-body);
  line-height: 1.6;
  margin: 0 0 24px;
}
.home-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  background: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
  padding: 0 20px;
  border-radius: 10px;
  font-size: var(--text-body);
  font-weight: 600;
  text-decoration: none;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}
.home-link:hover {
  background: color-mix(in srgb, var(--md-sys-color-primary) 88%, var(--md-sys-color-on-surface));
}
</style>
