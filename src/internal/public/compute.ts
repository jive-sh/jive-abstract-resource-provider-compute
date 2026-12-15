import { v } from "convex/values";
import {
  defineProvider, defineResourceType, ensuredOf, missing, personNeeded, refused, segmentedId,
  type OperationDefinition, type ProviderComponentApi,
} from "jive-abstract-connector";

/** Pools, workers and filesystems share the same naming rules. */
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/**
 * Workers and filesystems are named `<pool>/<name>`. The pool is what a connection's reach names (an organization's
 * workflows, say), so an organization connects its compute account once and grants each workflow the pools it uses.
 */
const pooledId = segmentedId({ parts: [{ name: "pool", allowed: NAME }, { name: "name", allowed: NAME }], ignoresCase: false, reach: "pool" });
const poolId = segmentedId({ parts: [{ name: "pool", allowed: NAME }], ignoresCase: false, reach: "pool" });

/**
 * What a worker may reach on the network, which its step's kind decides. `none`: nothing but what the compute system
 * itself needs to start the worker and take its result back. `addresses`: those CIDR blocks, on the ports given (all
 * where none are). `internet`: everything.
 */
export const network = v.union(
  v.object({ kind: v.literal("none") }),
  v.object({ kind: v.literal("addresses"), addresses: v.array(v.string()), ports: v.optional(v.array(v.number())) }),
  v.object({ kind: v.literal("internet") }),
);

/** How a worker ended, or that it hasn't. */
export const workerState = v.union(
  v.literal("starting"),
  v.literal("running"),
  v.literal("succeeded"),
  v.literal("failed"),
  v.literal("timedOut"),
);

const workerSpec = v.object({
  pool: v.string(),
  name: v.string(),
  /** The image the task runs, as a registry names it: `ghcr.io/acme/step:1.2.0`. */
  image: v.string(),
  /** The image's command, replaced; the image's own where empty. */
  command: v.array(v.string()),
  environment: v.record(v.string(), v.string()),
  /** The least the machine must have; the connector picks its system's cheapest size that has both. */
  cpus: v.number(),
  memoryGib: v.number(),
  /** Mount a filesystem from the same connection by its `<pool>/<name>` id. Omit `readOnly` for read-write access. */
  filesystems: v.array(v.object({
    filesystem: v.string(),
    path: v.string(),
    readOnly: v.optional(v.boolean()),
  })),
  network,
  /** From when `create` is answered: past it the task is stopped, its machine removed, and it ends `timedOut`. */
  timeoutSeconds: v.number(),
});

const workerResource = v.object({
  id: v.string(),
  pool: v.string(),
  name: v.string(),
  state: workerState,
  /** The container's exit code; null until it has exited, and for a worker that timed out. */
  exitCode: v.union(v.number(), v.null()),
  /** The end of what the task printed, at most 64 KiB; null until it has ended. */
  output: v.union(v.string(), v.null()),
  /**
   * How many machines the compute system itself shows for this worker, read from the system when the worker is
   * read: 1 while it runs, 0 once its machine is gone. More than 0 after it ended is a machine still costing money.
   */
  machines: v.number(),
  createdAt: v.number(),
  endedAt: v.union(v.number(), v.null()),
});

const runInPool = {
  requires: "run",
  authorizeAt: "createdIn",
} as const satisfies Pick<OperationDefinition, "requires" | "authorizeAt">;

// The connector checks ownership of this worker. A second grant on the worker would defeat the pool binding.
const workerTarget = { worker: workerResource.fields.id };

/**
 * Compute provides workers that each run one task from a container image and filesystems they can share.
 * The connector removes a worker's machine when its task ends, fails or runs past its deadline.
 * Calling `remove` stops it immediately. The result stays readable through `get` after the machine is gone.
 */
export const compute = defineProvider({
  kind: "compute",
  resourceTypes: {
    worker: defineResourceType({
      module: "workers",
      label: "Workers",
      description: "Machines that each run one task from a container image",
      spec: workerSpec,
      resource: workerResource,
      changes: v.object({}),
      parent: v.object({ pool: v.string() }),
      id: pooledId,
      createdIn: {
        id: poolId,
        read: ({ pool }) => poolId.ofParts({ pool }),
        write: (spec, { parts }) => ({
          ...spec,
          pool: parts["pool"]!,
          filesystems: spec.filesystems.map(({ readOnly = false, ...mount }) => ({ ...mount, readOnly })),
        }),
      },
      listedIn: {
        id: poolId,
        read: ({ pool }) => poolId.ofParts({ pool }),
        write: (parent, { parts }) => ({ ...parent, pool: parts["pool"]! }),
      },
      idAfter: () => "unchanged",
      permissions: ["run", "administer"],
      requires: { create: "run", get: "run", list: "administer", update: "administer", remove: "run" },
      operations: {
        createBound: {
          ...runInPool,
          args: { spec: workerSpec },
          returns: ensuredOf(workerResource),
        },
        getBound: {
          ...runInPool,
          args: workerTarget,
          returns: v.union(v.object({ status: v.literal("found"), resource: workerResource }), missing, refused),
        },
        removeBound: {
          ...runInPool,
          args: workerTarget,
          returns: v.union(v.object({ status: v.literal("removed") }), missing, personNeeded, refused),
        },
      },
    }),
    filesystem: defineResourceType({
      module: "filesystems",
      label: "Filesystems",
      description: "Filesystems that workers can mount and share",
      spec: v.object({ pool: v.string(), name: v.string(), sizeGib: v.number(), region: v.string() }),
      resource: v.object({
        id: v.string(),
        pool: v.string(),
        name: v.string(),
        sizeGib: v.number(),
        region: v.string(),
        state: v.union(v.literal("creating"), v.literal("ready")),
      }),
      /** Connectors may grow a filesystem but must never shrink it. */
      changes: v.object({ sizeGib: v.optional(v.number()) }),
      parent: v.object({ pool: v.string() }),
      id: pooledId,
      createdIn: {
        id: pooledId,
        read: ({ pool, name }) => pooledId.ofParts({ pool, name }),
        write: (spec, { parts }) => ({ ...spec, pool: parts["pool"]!, name: parts["name"]! }),
      },
      listedIn: {
        id: poolId,
        read: ({ pool }) => poolId.ofParts({ pool }),
        write: (parent, { parts }) => ({ ...parent, pool: parts["pool"]! }),
      },
      idAfter: () => "unchanged",
      permissions: ["mount", "administer"],
      requires: { create: "administer", get: "mount", list: "administer", update: "administer", remove: "administer" },
      operations: {},
    }),
  },
});

/** The functions a compute connector exposes, as the build checks them. */
export type ComputeComponentApi<Name extends string | undefined = string | undefined> = ProviderComponentApi<typeof compute, Name>;
