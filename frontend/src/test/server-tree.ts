import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";

type Props = Record<string, unknown>;

function isAsync(type: unknown): type is (props: Props) => Promise<ReactNode> {
  return typeof type === "function" && type.constructor.name === "AsyncFunction";
}

async function resolveValue(value: unknown): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map(resolveValue));
  return isValidElement(value) ? resolveServerTree(value) : value;
}

/**
 * Runs the async server components inside a rendered page so a unit test can render
 * the whole page. Client components are left for React to render.
 */
export async function resolveServerTree(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolveServerTree));
  if (!isValidElement(node)) return node;
  const { type, props, key } = node as ReactElement<Props>;
  if (isAsync(type)) return resolveServerTree(await type(props));
  const next: Props = { key };
  for (const [name, value] of Object.entries(props)) next[name] = await resolveValue(value);
  return createElement(type as string, next);
}
