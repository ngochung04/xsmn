import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'io.github.ngochung04.xsmn',
  appName: 'XSMN',
  webDir: 'dist',
  backgroundColor: '#f8fafc',
  plugins: {
    CapacitorUpdater: {
      autoUpdate: false,
      statsUrl: '',
      channelUrl: '',
    },
  },
}

export default config
