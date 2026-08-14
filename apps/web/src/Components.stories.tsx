import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button, Panel, StatusDot } from '@ono/ui';

function ComponentStates() {
  return (
    <div style={{ display: 'grid', gap: 24, maxWidth: 760 }}>
      <Panel>
        <p className="eyebrow">ACTION STATES</p>
        <div className="key-actions">
          <Button>DEFAULT ACTION</Button>
          <Button className="active">ACTIVE ACTION</Button>
          <Button disabled>DISABLED ACTION</Button>
        </div>
      </Panel>
      <Panel>
        <p className="eyebrow">VERIFICATION STATES</p>
        <div className="bridge-activity">
          <div>
            <span>
              <StatusDot state="scanning" /> SCANNING
            </span>
            <small>Local work in progress</small>
          </div>
          <div>
            <span>
              <StatusDot state="verified" /> VERIFIED
            </span>
            <small>Source quorum agrees</small>
          </div>
          <div>
            <span>
              <StatusDot state="warning" /> FROZEN
            </span>
            <small>Last verified state retained</small>
          </div>
        </div>
      </Panel>
      <div className="warning">
        <strong>IRREVERSIBLE BURN.</strong> Rank is not a safety endorsement.
      </div>
    </div>
  );
}

const meta = {
  title: 'Foundation/Shared states',
  component: ComponentStates,
  tags: ['autodocs'],
} satisfies Meta<typeof ComponentStates>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const RightToLeft: Story = { globals: { locale: 'ar' } };
