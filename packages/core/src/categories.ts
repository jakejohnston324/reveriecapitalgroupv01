import type { EmailCategory } from '@prisma/client';

export interface CategoryDef {
  key: EmailCategory;
  label: string;
  outlookColor: string; // Graph masterCategories preset color
  description: string;
}

export const CATEGORIES: Record<EmailCategory, CategoryDef> = {
  to_respond: {
    key: 'to_respond',
    label: '⚡ To Respond',
    outlookColor: 'preset0', // red
    description: 'A real person is waiting on a reply from the user.',
  },
  action_needed: {
    key: 'action_needed',
    label: '📋 Action Needed',
    outlookColor: 'preset4', // orange
    description: 'Requires the user to do something (sign, pay, review, decide) but not necessarily reply.',
  },
  fyi: {
    key: 'fyi',
    label: '👀 FYI',
    outlookColor: 'preset7', // blue
    description: 'Worth reading, no action or reply required.',
  },
  marketing: {
    key: 'marketing',
    label: '📰 Marketing',
    outlookColor: 'preset9', // purple
    description: 'Newsletters, promotions, product announcements, bulk mail.',
  },
  low_priority: {
    key: 'low_priority',
    label: '🗑 Low Priority',
    outlookColor: 'preset10', // gray-ish
    description: 'Automated notifications, receipts, no-reply mail, noise.',
  },
};

export const CATEGORY_KEYS = Object.keys(CATEGORIES) as EmailCategory[];

export function categoryForLabel(label: string): EmailCategory | null {
  for (const def of Object.values(CATEGORIES)) {
    if (def.label === label) return def.key;
  }
  return null;
}

export type LabelMap = Partial<Record<EmailCategory, string>>;
