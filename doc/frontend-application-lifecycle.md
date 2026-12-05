# Frontend Application Lifecycle

`FrontendApplication.start()` initializes the workbench in a fixed sequence. Code that starts work during `onStart` must not assume that the shell layout, restored widgets, or other services are already available.

## Startup states and contribution hooks

| State / hook | Timing | Guidance |
| --- | --- | --- |
| `initialize`, `configure`, `onStart` | Run during `startContributions()`, before the shell is attached. | Register commands, event handlers, and services here. Defer work that needs restored widgets or layout state until an appropriate later signal. |
| `attached_shell` | Set after the shell has been attached and one animation frame has elapsed. | The shell DOM exists, but layout restoration and default layout creation have not completed. |
| `initializeLayout` | Called by `createDefaultLayout()` only when no stored layout can be restored. | Use this to create an application-specific default layout. Do not rely on it when a stored layout is restored. |
| `initialized_layout` | Set after layout restoration or default layout creation and pending shell updates complete. | Widgets and restored layout state are available. Note that `onDidInitializeLayout` contributions run after this state is set. |
| `onDidInitializeLayout` | Called after `initialized_layout` has been set. | Use this for work that must run after both restored and default layouts. State watchers waiting for `initialized_layout` may resume before these hooks finish. |
| `ready` | Set after the shell reveal step and global event-listener registration. | The application is visible and ready for user interaction. Background work may still be pending. |

The authoritative startup order is in [`frontend-application.ts`](../packages/core/src/browser/frontend-application.ts). The possible state names are declared in [`frontend-application-state.ts`](../packages/core/src/common/frontend-application-state.ts).

## Waiting for a lifecycle state

Inject `FrontendApplicationStateService` and use `reachedState()` when a service needs to wait for a particular phase:

```ts
await applicationStateService.reachedState('initialized_layout');
```

Do not use `attached_shell` as a signal that the layout is restored. If the work also depends on `onDidInitializeLayout` hooks, use a promise provided by the responsible service rather than treating `initialized_layout` as completion of those hooks.

## Service-specific readiness

A lifecycle state cannot describe every asynchronous service initialization. If a service loads data or registers contributions after layout startup, expose its own readiness promise and let dependents await it. A common pattern is a `Deferred<void>` that the service resolves after successful initialization:

```ts
private readonly ready = new Deferred<void>();

async whenReady(): Promise<void> {
    await this.ready.promise;
}
```

Resolve the promise once the service is usable, and make the initialization failure explicit when callers must not continue with partial state. This avoids making unrelated services depend on incidental timing in `FrontendApplication.start()`.
