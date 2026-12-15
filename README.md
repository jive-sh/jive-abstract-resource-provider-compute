# jive-abstract-resource-provider-compute

The Jive compute provider defines how workflows run tasks and share files across compute systems. Each worker runs
one task on its own machine. Workers can mount the same filesystem, so they can share inputs without copying them
to each machine.

For example, a workflow can give each compiler read-only access to source files and let it write to a shared cache.
Set `filesystems` in the worker spec to an array like this one.

```ts
[
  { filesystem: "build/sources", path: "/src", readOnly: true },
  { filesystem: "build/cache", path: "/cache" },
]
```

Each entry names a filesystem on the worker's connection and a path inside its container. Omit `readOnly` or set it
to `false` for read-write access. Use `filesystems: []` when the worker needs no mounts.

This package is a library with no sign-in and no CLI. Signing in, the gate that checks every call, and the
`jive-connector` CLI that builds a connector belong to
[jive-abstract-connector](https://github.com/jive-sh/jive-abstract-connector), which defines `defineProvider` and
`defineConnector`. The definition is in `src/internal/public/compute.ts`.

## Resource types

| Type | Label | Module | Is | Permissions |
| --- | --- | --- | --- | --- |
| `worker` | Workers | `workers` | One machine running a task from a container image with its filesystem mounts and network access | `run` (create, get, remove and their bound variants), `administer` (list, update) |
| `filesystem` | Filesystems | `filesystems` | Shared files that persist after workers exit | `mount` (get), `administer` (create, list, update, remove) |

Workers and filesystems have IDs of the form `<pool>/<name>` (lowercase letters, digits and inner dashes, at most
40 characters each). A connection's reach lists the pools it covers.

## Running a worker from a workflow

A workflow declares one `worker` resource with the `run` permission. The organization binds it to one named pool,
such as `build`. The launcher derives the caller, connection and pool ID from that installed binding internally.
All three operations check `run` on the same pool (`authorizeAt: "createdIn"`).

1. `workers.createBound` takes the pool as `id` and the usual worker `spec`. The connector checks that `spec.pool`
   matches the binding and records who created the worker.
2. `workers.getBound` takes the same `id` and the full worker ID as `worker`, for example `build/compile-12`.
3. `workers.removeBound` takes the same arguments as `workers.getBound` and stops the worker.

Before reading or removing a worker, the connector checks that it belongs to that pool and connection and that
the caller created it. Sharing a pool gives callers no access to each other's workers. The connector runs cleanup
without creating per-worker grants. Each bound operation returns the same results as its standard counterpart.

Operators and CI can still use `workers.create` with `run` on the pool and `workers.get` and `workers.remove`
with `run` on the exact worker ID.

## A worker's life

1. `create` starts the machine from the spec: its `image` and `command`, `environment`, the least `cpus` and
   `memoryGib` it needs, its `filesystems`, its `network` (`none`, `addresses` with optional ports, or `internet`) and its
   `timeoutSeconds`. It answers `inProgress` while the machine starts.
2. `get` answers the worker's `state` (`starting`, `running`, `succeeded`, `failed` or `timedOut`). Once the container
   exits it also answers the container's `exitCode` and the end of what the task printed (`output`, at most 64 KiB).
   The `machines` count drops to 0 once the connector removes the worker's machine. A count above 0 after the worker
   ends means a machine is still running.
3. Once a worker has ended, by exiting, by failing to start or by passing its deadline, its machine is removed. The
   connector does this whoever asks, and `get` keeps answering the result. `remove` removes the machine at once.

A connector promises that no machine outlives its worker's deadline by more than the time its own cleanup takes. Its
README says how it keeps that promise and how it takes the result back.

## Decisions

- **One task per machine.** A step's sandbox is the machine, so whatever the task does with root inside it never
  reaches another task. The network a step's kind allows is applied to the whole machine.
- **Filesystems outlive workers.** An organization creates a filesystem once with `administer`. Removing a worker
  leaves the filesystem available to other workers.
- **No `update` of a worker.** A task's machine is never changed while it runs. A different task is a new worker.

## Implementing it

A connector lists this provider with every other provider its account offers, under one sign-in:

```ts
import { defineConnector } from "jive-abstract-connector";
import { compute } from "jive-abstract-resource-provider-compute";

export const connector = defineConnector({ providers: [compute], system });
```

The component implements `ComputeComponentApi` through its `connection`, `workers` and `filesystems` modules.
The connector's build checks their functions against that type. The connector must check `mount` on each filesystem
before mounting it and enforce each mount's access mode. A worker's `run` grant alone gives no filesystem access.
