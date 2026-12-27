import {defineConfig} from '@playwright/test'
export default defineConfig({
 testDir:'./tests',testMatch:'*.spec.mjs',workers:1,timeout:150000,expect:{timeout:45000},
 use:{baseURL:'http://localhost:8080',viewport:{width:1440,height:970},browserName:'chromium',launchOptions:{executablePath:process.env.CHROMIUM_PATH||undefined,args:['--disable-dev-shm-usage']}}
})
