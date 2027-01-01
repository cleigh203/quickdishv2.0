/**
 * Web-specific analytics
 * Uses Vercel Analytics for web, not available in native
 */

import { isWeb } from '@/utils/platform';

type AnalyticsProperties = Record<string, string | number | boolean | null>;
type AnalyticsWindow = Window & { va?: (event: 'pageview' | 'event', properties: AnalyticsProperties) => void };

/**
 * Track page view (web only)
 */
export const trackPageView = (path: string) => {
  if (!isWeb()) return;
  
  // Vercel Analytics
  if (typeof window !== 'undefined' && (window as AnalyticsWindow).va) {
    (window as AnalyticsWindow).va('pageview', { path: path.split(/[?#]/, 1)[0] });
  }
};

/**
 * Track event (web only)
 */
export const trackEvent = (eventName: string, properties?: AnalyticsProperties) => {
  if (!isWeb()) return;
  
  // Vercel Analytics
  if (typeof window !== 'undefined' && (window as AnalyticsWindow).va) {
    (window as AnalyticsWindow).va('event', { name: eventName, ...properties });
  }
};

