import { expect, it } from "vitest";
import { formatDiskBytes } from "@/lib/format-bytes";

it("writes disk sizes as docker system df does", () => {
  const sizes = [0, -1, 512, 33_596_803, 5_935_336_614, 12_431_527_834, 999_999, 999_999_999];
  expect(sizes.map(formatDiskBytes)).toEqual(["0 B", "0 B", "512 B", "33.6 MB", "5.94 GB", "12.4 GB", "1 MB", "1 GB"]);
});
