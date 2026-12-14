// Synthetic test failure only; no browser or external transport is started.
import{chromium}from'@playwright/test';chromium.launch=async()=>{throw Error('SYNTHETIC_MISSING_CI_BROWSER');};
