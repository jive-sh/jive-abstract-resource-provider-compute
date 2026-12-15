import { describe, expect, expectTypeOf, test } from "bun:test";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { compute, type ComputeComponentApi } from "../src/index";

const { worker, filesystem } = compute.resourceTypes;

describe("worker and filesystem ids", () => {
  test.each([
    { name: "a pool and a name", text: "decomp/run-12-compile", parsed: { id: "decomp/run-12-compile", reach: "decomp" } },
    { name: "one character each", text: "a/b", parsed: { id: "a/b", reach: "a" } },
  ])("$name parse into the pool the reach names", ({ text, parsed }) => {
    expect(worker.id.parse(text)).toMatchObject(parsed);
    expect(filesystem.id.parse(text)).toMatchObject(parsed);
  });

  test.each([
    { name: "no pool", text: "run-12" },
    { name: "a third part", text: "decomp/run/12" },
    { name: "capitals, which machine names would fold", text: "Decomp/run" },
    { name: "a leading dash", text: "decomp/-run" },
    { name: "a trailing dash", text: "decomp/run-" },
    { name: "a dot", text: "decomp/run.1" },
    { name: "41 characters", text: `decomp/${"a".repeat(41)}` },
    { name: "every resource", text: "decomp/*" },
  ])("$name is refused", ({ text }) => {
    expect(worker.id.parse(text)).toBeNull();
    expect(filesystem.id.parse(text)).toBeNull();
  });
});

const workerSpec = {
  pool: "decomp", name: "run-1", image: "ghcr.io/acme/step:1", command: [], environment: {}, cpus: 4, memoryGib: 8,
  filesystems: [], network: { kind: "none" as const }, timeoutSeconds: 600,
};

describe("where a resource is created", () => {
  test("a grant of run on a pool lets its holder start workers there", () => {
    const place = worker.createdIn.read(workerSpec);
    expect(place).toMatchObject({ id: "decomp", reach: "decomp" });
    expect(worker.createdIn.write(workerSpec, place!)).toEqual(workerSpec);
  });

  test("a filesystem is made at its own id", () => {
    const spec = { pool: "decomp", name: "compiler-cache", sizeGib: 50, region: "atl1" };
    expect(filesystem.createdIn.read(spec)).toMatchObject({ id: "decomp/compiler-cache", reach: "decomp" });
  });
});

describe("workers bound to one pool", () => {
  test("all three bound operations require run on the creation pool alone", () => {
    expect(Object.keys(worker.operations).sort()).toEqual(["createBound", "getBound", "removeBound"]);
    for (const operation of Object.values(worker.operations)) {
      expect(operation).toMatchObject({ requires: "run", authorizeAt: "createdIn" });
      expect(operation).not.toHaveProperty("idArguments");
    }
    expect(worker.createdIn.id.parse("decomp")).toMatchObject({ id: "decomp" });
    expect(worker.createdIn.id.parse("decomp/run-1")).toBeNull();
    expect(worker.createdIn.id.parse("*")).toBeNull();
    expect(worker.operations.createBound.args.spec).toBe(worker.spec);
    expect(filesystem.operations).toEqual({});
  });

  test("the bound API adds a pool ID to create and a separate worker ID to get and remove", () => {
    type Workers = ComputeComponentApi["workers"];
    type Caller = { holder: string; organization: string };
    type Target = { connection: string; caller: Caller; id: string; worker: string };
    expectTypeOf<FunctionArgs<Workers["createBound"]>>().toEqualTypeOf<{
      connection: string; caller: Caller; id: string; spec: FunctionArgs<Workers["create"]>["spec"];
    }>();
    expectTypeOf<FunctionArgs<Workers["getBound"]>>().toEqualTypeOf<Target>();
    expectTypeOf<FunctionArgs<Workers["removeBound"]>>().toEqualTypeOf<Target>();
    expectTypeOf<FunctionReturnType<Workers["createBound"]>>().toEqualTypeOf<FunctionReturnType<Workers["create"]>>();
    expectTypeOf<FunctionReturnType<Workers["getBound"]>>().toEqualTypeOf<FunctionReturnType<Workers["get"]>>();
    expectTypeOf<FunctionReturnType<Workers["removeBound"]>>().toEqualTypeOf<FunctionReturnType<Workers["remove"]>>();
  });
});

describe("worker filesystem mounts", () => {
  test("compute exposes workers and filesystems", () => {
    expect(Object.keys(compute.resourceTypes).sort()).toEqual(["filesystem", "worker"]);
    expect(filesystem).toMatchObject({ module: "filesystems", label: "Filesystems" });
  });

  test("the worker requires a list of filesystem ids and paths with an optional read-only flag", () => {
    const mounts = worker.spec.fields.filesystems;
    expect(mounts).toMatchObject({ kind: "array", isOptional: "required" });
    expect(Object.keys(mounts.element.fields).sort()).toEqual(["filesystem", "path", "readOnly"]);
    expect(mounts.element.fields).toMatchObject({
      filesystem: { kind: "string", isOptional: "required" },
      path: { kind: "string", isOptional: "required" },
      readOnly: { kind: "boolean", isOptional: "optional" },
    });
  });

  test("create defaults each mount to read-write and preserves explicit access modes", () => {
    const inputs = { filesystem: "decomp/inputs", path: "/inputs", readOnly: true };
    const cache = { filesystem: "decomp/cache", path: "/cache" };
    const outputs = { filesystem: "decomp/outputs", path: "/outputs", readOnly: false };
    const spec = { ...workerSpec, filesystems: [{ ...inputs }, cache, { ...outputs }] };
    const place = worker.createdIn.read(spec);
    expect(worker.createdIn.write(spec, place!).filesystems).toEqual([
      inputs, { ...cache, readOnly: false }, outputs,
    ]);
  });
});

describe("permissions", () => {
  test.each([{ type: worker, name: "worker" }, { type: filesystem, name: "filesystem" }])("every function of a $name needs a permission it declares", ({ type }) => {
    for (const permission of Object.values(type.requires)) expect(type.permissions).toContain(permission);
  });

  test("only get requires mount on a filesystem", () => {
    expect(filesystem.permissions).toEqual(["mount", "administer"]);
    expect(filesystem.requires).toEqual({
      create: "administer", get: "mount", list: "administer", update: "administer", remove: "administer",
    });
  });

  test("running a worker never needs administering the pool, and listing does", () => {
    expect(worker.permissions).toEqual(["run", "administer"]);
    expect(worker.requires).toEqual({
      create: "run", get: "run", list: "administer", update: "administer", remove: "run",
    });
  });
});
