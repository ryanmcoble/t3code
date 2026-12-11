import { expect, it } from "vite-plus/test";
import { addressCouncil } from "./council.ts";

it("addresses one prompt without overriding mentions or intercepting commands", () => {
  expect(addressCouncil("Review the diff", "Both")).toBe("Review the diff");
  expect(addressCouncil("Review the diff", "Peer")).toBe("@peer Review the diff");
  expect(addressCouncil("@peer-review/file", "Lead")).toBe("@lead @peer-review/file");
  expect(addressCouncil(" @LEAD Review", "Peer")).toBe(" @LEAD Review");
  expect(addressCouncil("/cross-check", "Lead")).toBe("/cross-check");
});
