
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.bedc.substationlogbook',
  appName: 'BEDC Substation Logbook',
  webDir: 'www',
  bundledWebRuntime: false,
  backgroundColor: '#141549',
  plugins: {
    LocalNotifications: {
      iconColor: '#141549'
    }
  }
};

export default config;
