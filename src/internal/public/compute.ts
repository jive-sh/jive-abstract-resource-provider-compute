import { v } from "convex/values";
import { defineProvider, defineResourceType, segmentedId, type ProviderComponentApi } from "jive-abstract-connector";

/** A pool's or a name's spelling: what every compute system takes in a machine's or a share's name. */
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/**
 * Workers and volumes are named `<pool>/<name>`. The pool is what a connection's reach names (an organization's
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

/**
 * Compute: machines that each run one task from a container image, and the volumes tasks share while they run (an
 * incremental compiler's cache). A worker is started by `create`, read by `get` until it has ended, and gone from the
 * system once it has: the connector removes its machine when the task ends, fails or runs past its deadline, whoever
 * asks, and `remove` removes it at once. A worker's result stays readable by `get` after its machine is gone.
 */
export const compute = defineProvider({
  kind: "compute",
  resourceTypes: {
    worker: defineResourceType({
      module: "workers",
      label: "Workers",
      description: "Machines that each run one task from a container image",
      spec: v.object({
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
        /** Volumes of the same connection mounted into the container, each at its path. */
        volumes: v.array(v.object({ volume: v.string(), path: v.string() })),
        network,
        /** From when `create` is answered: past it the task is stopped, its machine removed, and it ends `timedOut`. */
        timeoutSeconds: v.number(),
      }),
      resource: v.object({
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
      }),
      changes: v.object({}),
      parent: v.object({ pool: v.string() }),
      id: pooledId,
      createdIn: {
        id: poolId,
        read: ({ pool }) => poolId.ofParts({ pool }),
        write: (spec, { parts }) => ({ ...spec, pool: parts["pool"]! }),
      },
      listedIn: {
        id: poolId,
        read: ({ pool }) => poolId.ofParts({ pool }),
        write: (parent, { parts }) => ({ ...parent, pool: parts["pool"]! }),
      },
      idAfter: () => "unchanged",
      permissions: ["run", "administer"],
      requires: { create: "run", get: "run", list: "administer", update: "administer", remove: "run" },
      operations: {},
    }),
    volume: defineResourceType({
      module: "volumes",
      label: "Volumes",
      description: "File shares that the tasks running at once mount together",
      spec: v.object({ pool: v.string(), name: v.string(), sizeGib: v.number(), region: v.string() }),
      resource: v.object({
        id: v.string(),
        pool: v.string(),
        name: v.string(),
        sizeGib: v.number(),
        region: v.string(),
        state: v.union(v.literal("creating"), v.literal("ready")),
      }),
      /** A volume only grows: its system can't shrink one. */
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
