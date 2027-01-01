import type { NextFunction, Request, Response } from 'express';
import { hasFeature, PLAN_FEATURE_LABELS, planAccess, type PlanAccess, type PlanFeature, type SupportContact, type UnsubscribedAccess } from '@compass/shared';
import { store } from './store';

// What each plan unlocks, decided on the server for the signed-in center.
// Professional-only routes answer 403 plan_required to any other center, so
// hiding a tab in the web app is never the only thing keeping it closed.

/**
 * How a center with no subscription is treated. Centers opened before
 * subscriptions keep everything (full) unless COMPASS_UNSUBSCRIBED_PLAN=essentials
 * holds them to Essentials until they subscribe.
 */
export function unsubscribedAccess(env: NodeJS.ProcessEnv = process.env): UnsubscribedAccess {
  return env.COMPASS_UNSUBSCRIBED_PLAN?.trim().toLowerCase() === 'essentials' ? 'essentials' : 'full';
}

/**
 * Centers that keep everything while they have no subscription, even when
 * COMPASS_UNSUBSCRIBED_PLAN holds the rest to Essentials: test and demo
 * centers, by id, comma-separated in COMPASS_FULL_ACCESS_CENTERS. A center
 * listed here that subscribes follows its plan like any other.
 */
export function fullAccessCenters(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set((env.COMPASS_FULL_ACCESS_CENTERS ?? '').split(',').map(id => id.trim()).filter(Boolean));
}

/** The plan limits for the center in scope. */
export function currentAccess(): PlanAccess {
  const center = store().center;
  const unsubscribed = fullAccessCenters().has(center.id) ? 'full' : unsubscribedAccess();
  return planAccess(center, unsubscribed);
}

/** 403 unless the center's plan includes the feature. Runs after authenticate. */
export function requireFeature(feature: PlanFeature) {
  return (_req: Request, res: Response, next: NextFunction) => {
    if (hasFeature(currentAccess(), feature)) return next();
    return res.status(403).json({
      error: 'plan_required', feature, plan: 'professional',
      message: `${PLAN_FEATURE_LABELS[feature]} come${feature === 'training' ? '' : 's'} with the Professional plan. Upgrade in Subscription to use ${feature === 'training' ? 'them' : 'it'}.`,
    });
  };
}

export const DEFAULT_SUPPORT_EMAIL = 'support@childcarecompass.net';

/** Where the center asks for help: COMPASS_SUPPORT_EMAIL, flagged priority on Professional. */
export function supportContact(env: NodeJS.ProcessEnv = process.env): SupportContact {
  return { email: env.COMPASS_SUPPORT_EMAIL?.trim() || DEFAULT_SUPPORT_EMAIL, priority: hasFeature(currentAccess(), 'priority_support') };
}
