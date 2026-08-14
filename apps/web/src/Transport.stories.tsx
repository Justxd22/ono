import type { Meta, StoryObj } from '@storybook/react-vite';
import { UrPsbtDialog } from './UrPsbtDialog';
import { SafeCreativeImage } from './SafeCreativeImage';

function TransportStates({ mode }: { mode: 'qr' | 'creative' | 'invalid' }) {
  if (mode === 'qr')
    return (
      <UrPsbtDialog
        role="primary"
        mode={{ kind: 'export', psbt: Uint8Array.from({ length: 600 }, (_, index) => index % 251) }}
        onClose={() => undefined}
      />
    );
  const bytes = mode === 'creative' ? testPixel() : Uint8Array.of(1, 2, 3, 4);
  return (
    <PanelFrame>
      <SafeCreativeImage bytes={bytes} kind="banner" alt="Sanitized advertiser creative" />
    </PanelFrame>
  );
}

function PanelFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="manifest-preview" style={{ maxWidth: 700 }}>
      {children}
    </div>
  );
}

function testPixel(): Uint8Array {
  return Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X8W7WQAAAABJRU5ErkJggg==',
    ),
    (value) => value.charCodeAt(0),
  );
}

const meta = {
  title: 'Advertiser/Portable transport and media',
  component: TransportStates,
  args: { mode: 'creative' },
  argTypes: { mode: { control: 'inline-radio', options: ['creative', 'invalid', 'qr'] } },
} satisfies Meta<typeof TransportStates>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SanitizedCreative: Story = {};
export const InvalidCreative: Story = { args: { mode: 'invalid' } };
export const AnimatedPsbtQr: Story = { args: { mode: 'qr' }, parameters: { layout: 'fullscreen' } };
