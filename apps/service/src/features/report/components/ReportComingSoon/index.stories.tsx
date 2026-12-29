import type { Meta, StoryObj } from "@storybook/react";
import ReportComingSoon from "./index";

const meta = {
  title: "App/ReportComingSoon",
  component: ReportComingSoon,
  tags: ["autodocs"],
} satisfies Meta<typeof ReportComingSoon>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    title: "投稿を報告",
  },
};
