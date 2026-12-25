import { Alert, Linking, Platform } from 'react-native';
import backend from '../config/backend.cjs';

export const runtimeConfig = backend.resolveBackend({
  devicePreview: process.env.EXPO_PUBLIC_DEVICE_PREVIEW === '1',
  apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL,
  platform: Platform.OS,
  webOrigin: Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : undefined,
  // Metro and the local preview server provide a read-only schedule proxy.
  localScheduleProxy: true,
});


/** Do not let preview testers follow links into real tournaments or messaging apps. */
export async function openAppUrl(url: string) {
  if (runtimeConfig.devicePreview && !backend.previewLinkAllowed(url, runtimeConfig.apiBaseUrl)) {
    Alert.alert('1-Padel TEST', 'External links are disabled in the test version.');
    return;
  }
  await Linking.openURL(url);
}
