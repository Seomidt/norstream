import { requireOptionalNativeModule } from 'expo-modules-core';
export interface NorStreamHomeNative {
  publish(json: string): Promise<void>;
  open(): Promise<void>;
}
export const norStreamHomeNative = requireOptionalNativeModule<NorStreamHomeNative>('NorStreamHome');
