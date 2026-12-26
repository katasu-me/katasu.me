import type { Meta, StoryObj } from "@storybook/react";
import Button from "@/components/Button";
import SeeyouSoonDrawer from "./index";

const meta = {
  title: "App/SeeyouSoonDrawer",
  component: SeeyouSoonDrawer,
  parameters: {
    layout: "centered",
  },
  tags: ["autodocs"],
} satisfies Meta<typeof SeeyouSoonDrawer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    deleteAccount: async () => ({ success: false, error: "アカウントの削除に失敗しました" }),
    onSuccess: () => {},
    children: <Button variant="danger">アカウントを削除する</Button>,
  },
};
