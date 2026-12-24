import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { useRuntimeStore } from "@/lib/runtime";
import { SpecialistsSection } from "./SpecialistsSection";

const mode = vi.hoisted(() => ({ gateway: false }));
vi.mock("@/lib/webMode", async (original) => ({ ...await original<object>(), get isGatewayWeb() { return mode.gateway; } }));
vi.mock("@/lib/tauri", async (original) => ({ ...await original<object>(), isTauri: true, listSpecialists: async () => [{ id: "my-expert", description: "My local expert", skills: ["data-modeling"] }] }));
const agents = useRuntimeStore.getState().agents;
afterEach(() => { useRuntimeStore.setState({ agents }); mode.gateway = false; });
it("lists a managed expert once even when also loaded by the runtime", async () => {
  useRuntimeStore.setState({ agents: [{ name: "my-expert", mode: "subagent", description: "runtime duplicate" }, { name: "build", mode: "primary", description: "builder" }] });
  render(<MemoryRouter><SpecialistsSection query="" overview catalog={{ schemaVersion: 1, workflows: [], tools: [], packages: [{ id: "optics", title: "Optics", enabled: true, version: 1, templates: [], specialists: ["my-expert"] }] }} /></MemoryRouter>);
  expect(await screen.findByText("My local expert")).toBeVisible();
  expect(screen.getAllByText("my-expert")).toHaveLength(1);
  expect(screen.getByText(/Optics.*data-modeling/)).toBeVisible();
  expect(screen.getByText("my-expert").closest("a")).toHaveAttribute("href", "/skills/specialists/my-expert");
  expect(screen.getByText("New specialist").closest("a")).toHaveAttribute("href", "/skills/specialists/new");
  expect(screen.queryByText("build")).toBeNull();
});
it("keeps loaded experts visible on the gateway without native create", () => {
  mode.gateway = true;
  useRuntimeStore.setState({ agents: [{ name: "web-expert", description: "host expert", mode: "subagent" }] });
  render(<MemoryRouter><SpecialistsSection query="" overview={false} catalog={null} /></MemoryRouter>);
  expect(screen.getByText("web-expert")).toBeVisible();
  expect(screen.queryByText("New specialist")).toBeNull();
});
