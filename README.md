# jive-abstract-resource-provider-compute

The Jive resource provider for compute: where a workflow's tasks run. It defines what every compute system looks like
to Jive: its resource types (workers, each running one task on a machine of its own, and the volumes tasks share), the
fields each one takes and returns, the permissions a grant can give on it, and the functions a connector exposes for it.
A connector for a real system, such as `jive-connector-digitalocean`, implements it, so a workflow runs its tasks the
same way on every compute system, and the Jive app shows the same names for these resources on every compute
connector's page.

This package is a library with no sign-in and no CLI. Signing in, the gate that checks every call, and the
`jive-connector` CLI that builds a connector belong to
[jive-abstract-connector](https://github.com/jive-sh/jive-abstract-connector), which defines `defineProvider` and
`defineConnector`. The definition is in `src/internal/public/compute.ts`.

## Resource types

| Type | Label | Module | Is | Permissions |
| --- | --- | --- | --- | --- |
| `worker` | Workers | `workers` | One task: a machine of its own running one container image, with the volumes it mounts and the network its step's kind allows | `run` (create, get, remove), `administer` (list, update) |
| `volume` | Volumes | `volumes` | A file share that the tasks running at once mount together, such as an incremental compiler's cache | `mount` (get), `administer` (create, list, update, remove) |

Both are named `<pool>/<name>` (lowercase letters, digits and inner dashes, at most 40 characters each). The pool is
what a connection's reach names, so an organization connects its compute account once, and Jive's server grants each
workflow `run` on the pools it uses. A grant of `run` on a pool lets its holder start workers there. Reading and removing
a worker needs `run` on that worker, or on every worker (`*`).

## A worker's life

1. `create` starts the machine from the spec: its `image` and `command`, `environment`, the least `cpus` and
   `memoryGib` it needs, its `volumes`, its `network` (`none`, `addresses` with optional ports, or `internet`) and its
   `timeoutSeconds`. It answers `inProgress` while the machine starts.
2. `get` answers the worker's `state` (`starting`, `running`, `succeeded`, `failed` or `timedOut`). Once the container
   exits it also answers the container's `exitCode` and the end of what the task printed (`output`, at most 64 KiB).
   It also answers `machines`, how many machines the compute system shows for the worker when it is read (0.3.0): 0
   once its machine is gone, so a worker that ended with `machines` above 0 is a machine still running.
3. Once a worker has ended, by exiting, by failing to start or by passing its deadline, its machine is removed. The
   connector does this whoever asks, and `get` keeps answering the result. `remove` removes the machine at once.

A connector promises that no machine outlives its worker's deadline by more than the time its own cleanup takes. Its
README says how it keeps that promise and how it takes the result back.

## Decisions

- **One task per machine.** A step's sandbox is the machine, so whatever the task does with root inside it never
  reaches another task. The network a step's kind allows is applied to the whole machine.
- **Volumes are the provider's, not a worker's.** Tasks running at once share a volume, so it outlives every worker
  that mounts it, and an organization creates it once (`administer`).
- **No `update` of a worker.** A task's machine is never changed while it runs. A different task is a new worker.

## Implementing it

A connector lists this provider with every other provider its account offers, under one sign-in:

```ts
import { defineConnector } from "jive-abstract-connector";
import { compute } from "jive-abstract-resource-provider-compute";

export const connector = defineConnector({ providers: [compute], system });
```

Its component then exposes `ComputeComponentApi`, and the connector's build fails when the component's functions
differ from it.
