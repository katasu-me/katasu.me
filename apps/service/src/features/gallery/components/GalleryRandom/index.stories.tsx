import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type FetchRandomImagesInput, getRandomImagesQueryKey } from "../../server-fn/fetch-random";
import GalleryRandom from "./";

const FETCH_OPTIONS: FetchRandomImagesInput = { type: "user", userId: "test-user-id" };

// Storybookではサーバーから取得できないため、空の一覧を渡す（画像の表示はDraggableImagesのストーリーで確認する）
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } } });
queryClient.setQueryData(getRandomImagesQueryKey(FETCH_OPTIONS), []);

const meta = {
  title: "UserPage/GalleryRandom",
  component: GalleryRandom,
  parameters: {
    layout: "fullscreen",
  },
  decorators: [
    (Story) => (
      <QueryClientProvider client={queryClient}>
        <div style={{ width: "100vw", height: "100vh", position: "relative" }}>
          <Story />
        </div>
      </QueryClientProvider>
    ),
  ],
} satisfies Meta<typeof GalleryRandom>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    fetchOptions: FETCH_OPTIONS,
  },
};
