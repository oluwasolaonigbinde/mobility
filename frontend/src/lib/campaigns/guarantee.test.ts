import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { MIN_GUARANTEED_CARS } from "./guarantee";

it("asks for as many cars as the server's own rule", () => {
  const contract = JSON.parse(readFileSync("../openapi.json", "utf8"));
  const { cars } = contract.components.schemas.QuotationGuarantee.properties;
  expect(cars.minimum).toBe(MIN_GUARANTEED_CARS);
});
