import type { Meta, StoryObj } from '@storybook/react-vite';
import { Studio } from './Studio';

const meta = {
  title: 'Advertiser/Studio',
  component: Studio,
  tags: ['autodocs'],
  args: {
    epochs: { hourly: 900_006, daily: 900_144, weekly: 901_152, monthly: 902_880 },
    contentStores: [{ id: 'official-signet', url: 'https://store.invalid' }],
  },
} satisfies Meta<typeof Studio>;
export default meta;
type Story = StoryObj<typeof meta>;

export const EmptyDraft: Story = {};
export const RightToLeftLayout: Story = { globals: { locale: 'ar' } };
