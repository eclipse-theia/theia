# Coding Guidelines

## Indentation

Use 4 spaces per indentation level.

## Imports

Use `organize imports` to sort imports, and make sure the imports work properly (e.g. imports from `/src/` rather than `/lib/` for *.ts files may break builds).

## Names

<a name="pascalcase-type"></a>

* [1.](#pascalcase-type) Use PascalCase for `type` names.
<a name="pascalcase-enum"></a>
* [2.](#pascalcase-enum) Use PascalCase for `enum` values.
<a name="camelcase-fn"></a>
* [3.](#camelcase-fn)  Use camelCase for `function` and `method` names.
<a name="camelcase-var"></a>
* [4.](#camelcase-var)  Use camelCase for `property` names and `local variables`.
<a name="whole-words-names"></a>
* [5.](#whole-words-names) Use whole words in names when possible.
<a name="lower-case-names"></a>

```ts
// bad
const termWdgId = 1;

// good
const terminalWidgetId = 1;
```

* [6.](#lower-case-names) Use lower-case, dash-separated file names (e.g. `document-provider.ts`).
<a name="file-name"></a>
* [7.](#file-name) Name files after the main type it exports.

> Why? It should be easy to find a type by a file name.
<a name="one-large-class-per-file"></a>

* [7.1](#one-large-class-per-file) Avoid one file with many large classes; put each class in its own file.

> Why? It should be easy to find a class by a file name.
<a name="unique-names"></a>

* [8.](#unique-names) Give unique names to types and files. Use specific names to achieve it.

> Why? In order to avoid duplicate records in file and type search.

```ts
// bad
export interface TitleButton {}

// good
export interface QuickInputTitleButton {}
```

<a name="no_underscore_private"></a>

* [9.](#no_underscore_private) Do not use "_" as a prefix for private properties. Exceptions:
<a name="underscore_accessors"></a>
  * [9.1](#underscore_accessors) Exposing a property through get/set and using underscore for the internal field.
<a name="underscore_json"></a>
  * [9.2](#underscore_json) Attaching internal data to user-visible JSON objects.
<a name="event_names"></a>
* [10.](#event_names) Names of events follow the `on[Will|Did]VerbNoun?` pattern. The name signals if the event is going to happen (onWill) or already happened (onDid), what happened (verb), and the context (noun) unless obvious from the context.
<a name="unique-context-keys"></a>
* [11.](#unique-context-keys) Give unique names to keybinding contexts and keys to avoid collisions at runtime. Use specific names to achieve it.

```ts
// bad
export namespace TerminalSearchKeybindingContext {
    export const disableSearch = 'hideSearch';
}

// good
export namespace TerminalSearchKeybindingContext {
    export const disableSearch = 'terminalHideSearch';
}

// bad
const terminalFocusKey = this.contextKeyService.createKey<boolean>('focus', false);

// good
const terminalFocusKey = this.contextKeyService.createKey<boolean>('terminalFocus', false);
```

## Types

<a name="no-expose-types"></a>

* [1.](#no-expose-types) Do not export `types` or `functions` unless you need to share it across multiple components, [see as well](#di-function-export).
<a name="no-global-types"></a>
* [2.](#no-global-types) Do not introduce new `types` or `values` to the global namespace.
<a name="explicit-return-type"></a>
* [3.](#explicit-return-type) Always declare a return type in order to avoid accidental breaking changes because of changes to a method body.

## Interfaces/Symbols

<a name="interfaces-no-i-prefix"></a>

* [1.](#interfaces-no-i-prefix) Do not use `I` prefix for interfaces. Use `Impl` suffix for implementation of interfaces with the same name. See [624](https://github.com/theia-ide/theia/issues/624) for the discussion on this.
<a name="classes-over-interfaces"></a>
<a name="interfaces-over-classes"></a>
* [2.](#interfaces-over-classes) For services that are meant to be replaceable — which is most public services in Theia — declare an interface + symbol and export a default implementation. This lets adopters choose between *subclassing* the default and providing a *completely independent* implementation. Using a class as both the injection token and the type forces adopters to subclass, because they can only rebind to a type assignable to that class.

> Why? A class with any `private` or `protected` member is typed nominally, so a structurally-identical independent class is *not* assignable to it — only a subclass is. An interface + symbol removes that constraint: the adopter can subclass the default impl *or* implement the interface from scratch. Testing is also easier: a test double can satisfy the interface directly, whereas a class token forces tests to subclass the real implementation (and drag in its dependencies) just to provide a mock.

```ts
// good - interface + symbol + default implementation
export const TaskDefinitionRegistry = Symbol('TaskDefinitionRegistry');
export interface TaskDefinitionRegistry {
    register(definition: TaskDefinition): void;
}

@injectable()
export class TaskDefinitionRegistryImpl implements TaskDefinitionRegistry {
    register(definition: TaskDefinition): void {
    }
}
bind(TaskDefinitionRegistryImpl).toSelf().inSingletonScope();
bind(TaskDefinitionRegistry).toService(TaskDefinitionRegistryImpl);

// adopters can now do either of the following:
rebind(TaskDefinitionRegistry).to(MyRegistryFromScratch);      // independent implementation
rebind(TaskDefinitionRegistry).to(MyRegistryExtendingDefault); // subclass of TaskDefinitionRegistryImpl
```

**Exceptions**
<a name="class-token-internal"></a>

* [2.1](#class-token-internal) For services that are genuinely internal and not intended as extension points, a plain class used as both token and type is fine to avoid the interface + symbol ceremony. Keep injected fields `protected` so that subclassing remains possible even in this case.

```ts
@injectable()
export class InternalCache {
    protected readonly entries = new Map<string, unknown>();
}
bind(InternalCache).toSelf().inSingletonScope();
```

## Comments

* Use JSDoc style comments for `functions`, `interfaces`, `enums`, and `classes`

## Strings

* Use 'single quotes' for all strings that aren't [template literals](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Template_literals)

## null and undefined

Use `undefined`; do not use `null`.

## Internationalization/Localization

<a name="nls-localize"></a>

* [1.](#nls-localize) Always localize user-facing text with the `nls.localize(key, defaultValue, ...args)` function.

> What is user-facing text? Any strings that are hard-coded (not calculated) that could be in any way visible to the user, be it labels for commands and menus, messages/notifications/dialogs, quick-input placeholders or preferences.

<a name="nls-localize-args"></a>

* [1.1.](#nls-localize-args) Parameters for messages should be passed as the `args` of the `localize` function. They are inserted at the location of the placeholders - in the form of `{\d+}` - in the localized text. E.g. `{0}` will be replaced with the first `arg`, `{1}` with the second, etc.

```ts
// bad
nls.localize('hello', `Hello there ${name}.`);

// good
nls.localize('hello', 'Hello there {0}.', name);
```

<a name="nls-localize-by-default"></a>

* [1.2.](#nls-localize-by-default) The `nls.localizeByDefault` function automatically finds the translation key for VS Code's language packs just by using the default value as its argument and translates it into the currently used locale. If the `nls.localizeByDefault` function is not able to find a key for the supplied default value, a warning will be shown in the browser console. If there is no appropriate translation in VSCode, just use the `nls.localize` function with a new key using the syntax `theia/<package>/<id>`.

```ts
// bad
nls.localize('vscode/dialogService/close', 'Close');

// good
nls.localizeByDefault('Close');
```

<a name="nls-utilities"></a>

* [2.](#nls-utilities) Use utility functions where possible:

  * `Command.toLocalizedCommand` should be used when the label requires a custom localization key (using `nls.localize` internally).
  * `Command.toDefaultLocalizedCommand` should be used when the label and category already exist in VS Code's language packs (using `nls.localizeByDefault` internally).

```ts
// bad
command: Command = { label: nls.localize('theia/my-package/myCommand', 'My Custom Label'), originalLabel: 'My Custom Label' };

// good - use toLocalizedCommand with a custom localization key
command = Command.toLocalizedCommand(
    { id: 'my-command-id', label: 'My Custom Label' },
    'theia/my-package/myCommand'
);

// good - use toDefaultLocalizedCommand when the label exists in VS Code's language packs
command = Command.toDefaultLocalizedCommand(
    { id: 'my-command-id', label: 'Close Editor' }
);
```

<a name="nls-rich-content-markdown"></a>

* [3.](#nls-rich-content-markdown) For localizing rich content (HTML), use Markdown instead of HTML strings.

> Why? Markdown ensures valid, well-formed HTML and aligns with VS Code's approach for rich content (e.g., in detailed preference descriptions). Theia already supports rendering Markdown to HTML.

```tsx
// bad - localizing HTML fragments individually
<div className="content">
    <h1>{nls.localize('key1', 'Title')}</h1>
    <p>{nls.localize('key2', 'First paragraph.')}</p>
    <p>{nls.localize('key3', 'Second paragraph.')}</p>
</div>

// bad - using dangerouslySetInnerHTML with HTML strings
<div dangerouslySetInnerHTML={{
    __html: DOMPurify.sanitize(nls.localize('key', `
        <h1>Title</h1>
        <p>First paragraph.</p>
        <p>Second paragraph.</p>
    `))
}} />

// good - using MarkdownRenderer
import { MarkdownRenderer } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import { MarkdownString } from '@theia/core/lib/common/markdown-rendering/markdown-string';

@injectable()
export class MyService {
    @inject(MarkdownRenderer)
    protected readonly markdownRenderer: MarkdownRenderer;

    renderWelcome(): HTMLElement {
        const markdownContent = nls.localize('theia/mypackage/welcomeMessage', `
# Welcome to My Feature

This feature provides the following capabilities:
- **Feature A**: Description of feature A
- **Feature B**: Description of feature B

Learn more in the [documentation](https://theia-ide.org/docs/).
`);
        const rendered = this.markdownRenderer.render(new MarkdownString(markdownContent));
        return rendered.element;
    }
}
```

> [!NOTE]
> When Markdown is not suitable and HTML must be used, ensure content is sanitized with `DOMPurify.sanitize()` before rendering with `dangerouslySetInnerHTML`.

<a name="nls-preload"></a>

* [4.](#nls-preload) Do not read a localized string while a module of the preload phase is being loaded, that is at the top level of the module rather than from a function called later. The localization data is only available once the `Preloader` has run, so a string read before that stays in English for the rest of the session.

> This applies to the modules that a preload entry point imports as well, which is why such an entry point should import the symbols it needs from the modules that declare them rather than through a barrel such as `@theia/core/lib/common`. The `@theia/preload-localization-check` ESLint rule reports both cases.

```ts
// bad - evaluated when the module is loaded
export namespace ProgressMessage {
    export const Cancel = nls.localizeByDefault('Cancel');
}

// good - evaluated when the string is needed
export namespace ProgressMessage {
    export function cancel(): string {
        return nls.localizeByDefault('Cancel');
    }
}
```

## Style

* Use arrow functions `=>` over anonymous function expressions.
* Only surround arrow function parameters when necessary. For example, `(x) => x + x` is wrong, but the following are correct:

```javascript
x => x + x
(x,y) => x + y
<T>(x: T, y: T) => x === y
```

* Always surround loop and conditional bodies with curly braces.
* Open curly braces always go on the same line as whatever necessitates them.
* Parenthesized constructs should have no surrounding whitespace. A single space follows commas, colons, and semicolons in those constructs. For example:

```javascript
for (var i = 0, n = str.length; i < 10; i++) { }
if (x < 10) { }
function f(x: number, y: string): void { }
```

* Use a single declaration per variable statement <br />(i.e. use `var x = 1; var y = 2;` over `var x = 1, y = 2;`).
* `else` goes on the line of the closing curly brace.

## Frontend Application Lifecycle

See [Frontend Application Lifecycle](frontend-application-lifecycle.md) for the startup order, contribution hooks, state-service timing, and service readiness guidance. In particular, do not assume that `attached_shell` means the layout is restored or that `initialized_layout` waits for all `onDidInitializeLayout` hooks.

## Dependency Injection

<a name="property-injection"></a>

* [1.](#property-injection) Use property injection over construction injection. Adding new dependencies via the construction injection is a breaking change.
<a name="post-construct"></a>
* [2.](#post-construct) Use a method decorated with `postConstruct` rather than the constructor to initialize an object, for example to register event listeners.

```ts
@injectable()
export class MyComponent {

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @postConstruct()
    protected init(): void {
        this.shell.activeChanged.connect(() => this.doSomething());
    }

}
```

<a name="singleton-scope"></a>

* [3.](#singleton-scope) Make sure to add `inSingletonScope` for singleton instances, otherwise a new instance will be created on each injection request.

```ts
// bad
bind(CommandContribution).to(LoggerFrontendContribution);

// good
bind(LoggerFrontendContribution).toSelf().inSingletonScope();
bind(CommandContribution).toService(LoggerFrontendContribution);
```

> Why? Binding the implementation to itself lets adopters `rebind(LoggerFrontendContribution)` to substitute a subclass. If it is bound only under the contribution symbol, they have to resort to contribution filters instead.

<a name="di-function-export"></a>

* [4.](#di-function-export) Don't export functions. Convert them into methods of an injectable service. A function can be neither overridden nor rebound to change its behavior or work around a bug. Declare the service as an interface + symbol, see [Interfaces/Symbols 2](#interfaces-over-classes).

```ts
// bad
export function createWebSocket(url: string): WebSocket {
    ...
}

// good
export const WebSocketProvider = Symbol('WebSocketProvider');
export interface WebSocketProvider {
    createWebSocket(url: string): WebSocket;
}

@injectable()
export class WebSocketProviderImpl implements WebSocketProvider {
    createWebSocket(url: string): WebSocket {
        ...
    }
}

@injectable()
export class MyWebSocketProvider extends WebSocketProviderImpl {
    override createWebSocket(url: string): WebSocket {
        // create a web socket with custom options
    }
}

rebind(WebSocketProvider).to(MyWebSocketProvider).inSingletonScope();
```

**Exceptions**
<a name="di-convenient-function-export"></a>

* [4.1](#di-convenient-function-export) Convenient functions which are based on the stable API can be exported in the corresponding namespace.

In this case clients:

* can customize behaviour via exchanging the API implementation
* have a choice to use convenient functions or an API directly

```ts
export namespace MonacoEditor {
    // convenient function to get a Monaco editor based on the editor manager API
    export function getCurrent(manager: EditorManager): MonacoEditor | undefined {
        return get(manager.currentEditor);
    }
    ...
}
```

<a name="di-json-function-export"></a>

* [4.2](#di-json-function-export) The special case of [4.1](#di-convenient-function-export) is functions on a JSON type.

JSON types are not supposed to be *implementable*, but only *instantiable*. They cannot have functions to avoid serialization issues.

```ts
export interface CompositeTreeNode extends TreeNode {
    children: ReadonlyArray<TreeNode>;

    // bad - JSON types should not have functions
    getFirstChild(): TreeNode | undefined;
}

// good - JSON types can have corresponding namespaces with functions
export namespace CompositeTreeNode {
    export function getFirstChild(parent: CompositeTreeNode): TreeNode | undefined {
        return parent.children[0];
    }
    ...
}

// bad - JSON types should not be implemented
export class MyCompositeTreeNode implements CompositeTreeNode {
    ...
}

// good - JSON types can be extended
export interface MyCompositeTreeNode extends CompositeTreeNode {
    ...
}
```

<a name="di-auxiliary-function-export"></a>

* [4.3](#di-auxiliary-function-export) Auxiliary functions which are called from the customizable context can be exported in the corresponding namespace.

> [!NOTE]
> A namespace that exports functions cannot share its name with a `const` symbol, so this pattern applies to services whose class is also the injection token (see [Interfaces/Symbols 2.1](#class-token-internal)).

```ts
@injectable()
export class DirtyDiffModel {
    // This method can be overridden. Subclasses have access to `DirtyDiffModel.documentContentLines`.
    protected handleDocumentChanged(document: TextEditorDocument): void {
        this.currentContent = DirtyDiffModel.documentContentLines(document);
        this.update();
    }
}
export namespace DirtyDiffModel {
    // the auxiliary function
    export function documentContentLines(document: TextEditorDocument): ContentLines {
        ...
    }
}
```

<a name="di-factory-over-new"></a>

* [5.](#di-factory-over-new) In injectable classes, avoid direct constructor calls for objects that are reasonable to customize. Use an injected factory instead.

> Why? A factory can be rebound by adopters to customize the created instance. If a manager directly creates `new XYZImpl()`, adopters have to subclass and rebind the whole manager just to replace the created object.

Direct construction is still fine for implementation details, for example for simple values, collections, and helper objects like `new Map()`.

```ts
// bad
@injectable()
export class MyManager {

    protected createModel(): MyModelImpl {
        return new MyModelImpl();
    }

}

// good
export const MyModelFactory = Symbol('MyModelFactory');
export type MyModelFactory = () => MyModel;

@injectable()
export class MyManager {

    @inject(MyModelFactory)
    protected readonly modelFactory: MyModelFactory;

    protected createModel(): MyModel {
        return this.modelFactory();
    }

}
```

For classes that need runtime parameters, pass an options object to the factory. The following simplified example is inspired by the process task runner:

```ts
export const TaskProcessOptions = Symbol('TaskProcessOptions');
export interface TaskProcessOptions {
    label: string;
    process: Process;
}

export const ProcessTask = Symbol('ProcessTask');
export interface ProcessTask {
    readonly label: string;
}

@injectable()
export class ProcessTaskImpl implements ProcessTask {

    @inject(TaskProcessOptions)
    protected readonly options: TaskProcessOptions;

    get label(): string {
        return this.options.label;
    }

}

export const TaskFactory = Symbol('TaskFactory');
export type TaskFactory = (options: TaskProcessOptions) => ProcessTask;

@injectable()
export class ProcessTaskRunner {

    @inject(TaskFactory)
    protected readonly taskFactory: TaskFactory;

    protected createTask(task: TaskConfiguration, process: Process): ProcessTask {
        return this.taskFactory({
            label: task.label,
            process
        });
    }

}

bind(ProcessTask).to(ProcessTaskImpl);
bind(TaskFactory).toFactory(ctx => (options: TaskProcessOptions) => {
    const child = new Container({ defaultScope: 'Singleton' });
    child.parent = ctx.container;
    child.bind(TaskProcessOptions).toConstantValue(options);
    return child.get<ProcessTask>(ProcessTask);
});
```

<a name="no-multi-inject"></a>

* [6.](#no-multi-inject) Don't use InversifyJS's `@multiInject`, use Theia's utility `ContributionProvider` to inject multiple instances.

> Why?
>
> * `ContributionProvider` is a documented way to introduce contribution points. See `Contribution-Points`: <https://www.theia-ide.org/docs/services_and_contributions>
> * If nothing is bound to an identifier, multi-inject resolves to `undefined`, not an empty array. `ContributionProvider` provides an empty array.
> * Multi-inject does not guarantee the same instances are injected if an extender does not use `inSingletonScope`. `ContributionProvider` caches instances to ensure uniqueness.
> * `ContributionProvider` supports filtering. See `ContributionFilterRegistry`.

<a name="bind-root-contribution-provider"></a>

* [7.](#bind-root-contribution-provider) Use `bindRootContributionProvider` instead of `bindContributionProvider` when binding contribution providers in the main (root) container.

`bindContributionProvider` captures a reference to whichever container first resolves the provider. If that container is a child (e.g. created for a widget or a transient binding), the provider will permanently retain that child container and everything cached in it, causing a memory leak.

`bindRootContributionProvider` avoids this by walking to the root container before constructing the provider, ensuring that only the long-lived root container is retained.

```ts
// bad — risks retaining a child container reference
bindContributionProvider(bind, MyContribution);

// good — always resolves against the root container
bindRootContributionProvider(bind, MyContribution);
```

`bindContributionProvider` is still appropriate when the contributions themselves are scoped to a child container rather than the main application container, for example:

* **Connection-scoped containers** created by `ConnectionContainerModule.create(...)`, where services are bound per-connection.
* **Test containers**, where a standalone container is constructed for a unit test.

See: <https://github.com/eclipse-theia/theia/issues/10877#issuecomment-1107000223>

## CSS

<a name="css-use-lower-case-with-dashes"></a>

* [1.](#css-use-lower-case-with-dashes) Use the `lower-case-with-dashes` format.
<a name="css-prefix-global-classes"></a>
* [2.](#css-prefix-global-classes) Prefix classes with `theia` when used as global classes.
<a name="no-styles-in-code"></a>
* [3.](#no-styles-in-code) Do not define styles in code. Introduce proper CSS classes.

> Why? It is not possible to play with such styles in the dev tools without recompiling the code. CSS classes can be edited in the dev tools.
<a name="css-ship-with-markup"></a>

* [4.](#css-ship-with-markup) Ship the CSS for a package's markup with the package itself or with one of its dependencies. The same applies to the colors it uses: register them in the package or in one of its dependencies. Another package may restyle that markup inside its own UI, but it must not be the only place that styles it.

> Why? An application does not have to contain every Theia package. If the only rule for a class, or the only registration of a color, ships with a package that the application leaves out, the markup is rendered unstyled. `npm run lint:css` reports such cases and runs as part of `npm run lint`.

## Theming

<a name="theming-no-css-color-variables"></a>

* [1.](#theming-no-css-color-variables) Do not introduce CSS color variables. Implement `ColorContribution` and use `ColorRegistry.register` to register new colors.
<a name="theming-no-css-color-values"></a>
* [2.](#theming-no-css-color-values) Do not introduce hard-coded color values in CSS. Instead, refer to [VS Code colors](https://code.visualstudio.com/api/references/theme-color) in CSS by prefixing them with `--theia` and replacing all dots with dashes. For example `widget.shadow` color can be referred to in CSS with `var(--theia-widget-shadow)`.

> [!NOTE]
> `ColorApplicationContribution` sets every registered color on the document element under both the `--theia-` and the `--vscode-` prefix, so that VS Code extensions referencing `--vscode-` prefixed color variables (e.g. in inline styles of rendered HTML) work in Theia.
> Theia's own code should always use the `--theia-` prefix; do not add ad-hoc `--vscode-` aliases in CSS files.

<a name="theming-derive-colors-from-vscode"></a>
* [3.](#theming-derive-colors-from-vscode) Always derive new colors from existing [VS Code colors](https://code.visualstudio.com/api/references/theme-color). New colors can be derived from an existing color by plain reference, e.g. `dark: 'widget.shadow'`, or transformation, e.g. `dark: Color.lighten('widget.shadow', 0.4)`.

> Why? Otherwise, there is no guarantee that new colors will fit well into new VSCode color themes.
<a name="theming-theia-colors"></a>

* [4.](#theming-theia-colors) Apply different color values only in concrete Theia themes, see [Light (Theia)](https://github.com/eclipse-theia/theia/blob/master/packages/monaco/data/monaco-themes/vscode/light_theia.json), [Dark (Theia)](https://github.com/eclipse-theia/theia/blob/master/packages/monaco/data/monaco-themes/vscode/dark_theia.json) and [High Contrast (Theia)](https://github.com/eclipse-theia/theia/blob/master/packages/monaco/data/monaco-themes/vscode/hc_theia.json) themes.
<a name="theming-variable-naming"></a>
* [5.](#theming-variable-naming) Names of variable follow the `object.property` pattern.

```ts
// bad
'button.secondary.foreground'
'button.secondary.disabled.foreground'

// good
'secondaryButton.foreground'
'secondaryButton.disabledForeground'
```

## React

<a name="no-react-import-for-jsx"></a>

* [1.](#no-react-import-for-jsx) Do not import React just to write JSX. All Theia packages are compiled with React's automatic JSX runtime, so the compiler emits the runtime import itself. Only import React where `React.*` types or APIs are used, and always from the shared re-export so that a single React instance is used.

```tsx
// bad - the import is unused, `noUnusedLocals` will report it
import * as React from '@theia/core/shared/react';

export const Hint = () => <div className='hint' />;

// good - no import needed for plain JSX
export const Hint = () => <div className='hint' />;

// good - React is imported because `React.ReactNode` is used
import * as React from '@theia/core/shared/react';

export class MyWidget extends ReactWidget {
  render(): React.ReactNode {
    return <div className='hint' />;
  }
}
```

<a name="no-bind-fn-in-event-handlers"></a>

* [2.](#no-bind-fn-in-event-handlers) Do not bind functions in event handlers.
  * Extract a React component if you want to pass state to an event handler function.

> Why? Because doing so creates a new instance of the event handler function on each render and breaks React element caching leading to re-rendering and bad performance.

```ts
// bad
class MyWidget extends ReactWidget {
  render(): React.ReactNode {
    return <div onClick={this.onClickDiv.bind(this)} />;
  }

  protected onClickDiv(): void {
    // do stuff
  }
}

// bad
class MyWidget extends ReactWidget {
  render(): React.ReactNode {
    return <div onClick={() => this.onClickDiv()} />;
  }

  protected onClickDiv(): void {
    // do stuff
  }
}

// very bad
class MyWidget extends ReactWidget {
  render(): React.ReactNode {
    return <div onClick={this.onClickDiv} />;
  }

  protected onClickDiv(): void {
    // do stuff, no `this` access
  }
}

// good
class MyWidget extends ReactWidget {
  render(): React.ReactNode {
    return <div onClick={this.onClickDiv} />
  }

  protected onClickDiv = () => {
    // do stuff, can access `this`
  }
}
```

## URI/Path

<a name="uri-over-path"></a>

* [1.](#uri-over-path) Pass URIs between frontend and backend, never paths. URIs should be sent as strings in JSON-RPC services, e.g. `RemoteFileSystemServer` accepts strings, not URIs.

> Why? Frontend and backend can have different operating systems leading to incompatibilities between paths. URIs are normalized in order to be OS-agnostic.
<a name="frontend-fs-path"></a>

* [2.](#frontend-fs-path) Use `FileService.fsPath` to get a path on the frontend from a URI.
<a name="backend-fs-path"></a>
* [3.](#backend-fs-path) Use `FileUri.fsPath` to get a path on the backend from a URI. Never use it on the frontend.
<a name="explicit-uri-scheme"></a>
* [4.](#explicit-uri-scheme) Always define an explicit scheme for a URI.

> Why? A URI without scheme will fall back to `file` scheme for now; in the future it will lead to a runtime error.
<a name="frontend-path"></a>

* [5.](#frontend-path) Use `Path` Theia API to manipulate paths on the frontend. Don't use Node.js APIs like `path` module. Also see [the code organization guideline](code-organization.md).
<a name="backend-fs"></a>
* [6.](#backend-fs) On the backend, use Node.js APIS to manipulate the file system, like `fs` and `fs-extra` modules.

> Why? `FileService` is to expose file system capabilities to the frontend only. It's aligned with expectations and requirements on the frontend. Using it on the backend is not possible.
<a name="use-long-name"></a>

* [7.](#use-long-name) Use `LabelProvider.getLongName(uri)` to get a system-wide human-readable representation of a full path. Don't use `uri.toString()` or `uri.path.toString()`.
<a name="use-short-name"></a>
* [8.](#use-short-name) Use `LabelProvider.getName(uri)` to get a system-wide human-readable representation of a simple file name.
<a name="use-icon"></a>
* [9.](#use-icon) Use `LabelProvider.getIcon(uri)` to get a system-wide file icon.
<a name="uri-no-string-manipulation"></a>
* [10.](#uri-no-string-manipulation) Don't use `string` to manipulate URIs and paths. Use `URI` and `Path` capabilities instead, like `join`, `resolve` and `relative`.

> Why? Because object representation can handle corner cases properly, like trailing separators.

```ts
// bad
uriString + '/' + pathString

// good
new URI(uriString).join(pathString)

// bad
pathString.substring(absolutePathString.length + 1)

// good
new Path(absolutePathString).relative(pathString)
```

## Bundled Resources

<a name="bundled-resource-provider"></a>

* [1.](#bundled-resource-provider) Resolve resources that ship with the application through `BundledResourceProvider` (`@theia/core/lib/node`) before handing their path to a process outside of the application, e.g. a shell, a debug adapter or another tool.

> Why? An Electron application packaged with `asar: true` keeps its resources in an archive. Paths into that archive can only be read through Electron's patched `fs` module, so an external process fails to read them. The provider returns the resource at a location outside of the archive, extracting it if the packaging step did not unpack it.

```ts
// bad - the path points into `app.asar` in a packaged application
const scriptPath = path.join(__dirname, 'scripts', 'setup.sh');
spawn(shell, [scriptPath]);

// good
const scriptPath = await this.bundledResourceProvider.resolveExternalPath(path.join(__dirname, 'scripts'));
spawn(shell, [path.join(scriptPath, 'setup.sh')]);
```

> [!NOTE]
> Resolve the directory that a script needs rather than the single file, so that files referring to each other stay together.

## Logging

<a name="use-named-loggers"></a>

* [1.](#use-named-loggers) Whenever you need to log and you are within an Inversify context, inject a named logger

```ts
// bad
@inject(ILogger)
protected readonly logger: ILogger;

// without a named logger this is the same call as 'console.info'
this.logger.info(``);

// good
@inject(ILogger) @named('my-logger')
this.logger.info(``)
```

> Why? The log level of all named loggers can be separately configured and even changed at runtime. This is useful for filtering logs to only the use cases the developer is interested in. See [here](https://github.com/eclipse-theia/theia/tree/master/packages/core#logging-configuration) for more information.

<a name="naming-loggers"></a>

* [2.](#naming-loggers) Use the following convention when naming loggers: `[optional-purpose]package-name:class-name#optional-suffix`

```ts
// bad
@inject(ILogger) @named('MyClass')
protected readonly logger: ILogger;

// good
@inject(ILogger) @named('remote:BackendRemoteServiceImpl');
```

> Following this convention allows to conveniently configure log levels for purpose, packages and concrete classes.

## Start-up

<a name="startup-no-awaited-request"></a>

* [1.](#startup-no-awaited-request) Do not await a request to the backend in a start-up hook: `initialize`, `configure`, `onStart`, `initializeLayout` and `onDidInitializeLayout` of a `FrontendApplicationContribution`, and `onStart` of the command, keybinding and menu registries. Start the request and continue when it settles, or defer the work until `FrontendApplicationStateService.reachedState('ready')` or an idle callback.

> Why? The hooks of all contributions run one after the other, so every awaited round trip adds directly to the time until the workbench is shown, which is what the user waits for.

```ts
// bad - the start-up waits for the round trip
async configure(): Promise<void> {
    const configDirUri = await this.environments.getConfigDirUri();
    this.encodingRegistry.registerOverride({ encoding: UTF8, parent: new URI(configDirUri) });
}

// good - the override is registered when the answer arrives
configure(): void {
    this.environments.getConfigDirUri()
        .then(configDirUri => this.encodingRegistry.registerOverride({ encoding: UTF8, parent: new URI(configDirUri) }))
        .catch(error => this.logger.error('Could not register the encoding override.', error));
}
```

<a name="startup-needed-request"></a>

* [1.1](#startup-needed-request) A result that the workbench cannot be shown without should be requested once, as early as possible, and cached where it is stable across sessions, so that the start-up uses the cached value and only refreshes it in the background. See `CachedElectronKeyboardLayoutProvider` for the native keyboard layout.

<a name="startup-no-serial-requests"></a>

* [2.](#startup-no-serial-requests) A service that the layout restore waits for, such as the workspace roots or the preferences, must not await a request whose result nothing waits for, e.g. recording the most recently used workspace, and should initialize independent parts concurrently rather than one after the other, as `PreferenceServiceImpl.initializeProviders` does for the scope providers.

## Workspace Trust

Theia supports [Workspace Trust](https://theia-ide.org/docs/workspace_trust/) to protect users from potentially harmful code in untrusted repositories. Features that execute code or load external content from the workspace must be gated behind workspace trust.

<a name="workspace-trust-check"></a>

* [1.](#workspace-trust-check) Features that execute workspace-provided code (tasks, debug configurations, scripts) or load workspace-provided content (prompt templates, configuration files that influence behavior) must check workspace trust before proceeding. Use `WorkspaceTrustService` to check or request trust.

```ts
@inject(WorkspaceTrustService)
protected readonly workspaceTrustService: WorkspaceTrustService;

// Check current trust state
if (!this.workspaceTrustService.isWorkspaceTrusted()) {
    return; // disable the feature
}

// Or request trust from the user (shows dialog if not yet decided)
const trusted = await this.workspaceTrustService.requestWorkspaceTrust();
if (!trusted) {
    return;
}
```

<a name="workspace-trust-restrictions"></a>

* [2.](#workspace-trust-restrictions) When a feature is restricted in untrusted workspaces, register a `WorkspaceRestrictionContribution` so that the Restricted Mode status bar tooltip can inform the user about what is disabled.

```ts
bind(WorkspaceRestrictionContribution).toDynamicValue((): WorkspaceRestrictionContribution => ({
    getRestrictions(): WorkspaceRestriction[] {
        return [{
            label: nls.localize('theia/myPackage/restricted', 'My Feature is disabled in Restricted Mode')
        }];
    }
})).inSingletonScope();
```

<a name="workspace-trust-context-key"></a>

* [3.](#workspace-trust-context-key) Use the `isWorkspaceTrusted` context key when workspace trust should control menu or command visibility.

<a name="workspace-trust-restricted-preferences"></a>

* [4.](#workspace-trust-restricted-preferences) Mark a preference as `restricted` in its schema when a value from a workspace or folder settings file could do harm before the user trusts the workspace, for example a command to run, a server to contact or a permission to grant. Set `defaultRestricted: true` on a schema whose preferences are restricted unless they opt out. The preference providers leave out the workspace and folder values of a restricted preference until the workspace is trusted, so a reader needs no trust check of its own. In a trusted workspace these values apply once the trust state is known, which is after `PreferenceService.ready`, so listen for preference changes instead of reading the value once at startup.

```ts
export const myFeaturePreferenceSchema: PreferenceSchema = {
    defaultRestricted: true,
    properties: {
        'myFeature.serverCommand': {
            type: 'string'
        },
        'myFeature.fontSize': {
            type: 'number',
            restricted: false
        }
    }
};
```

## "To Do" Tags

There are situations where we can't properly implement some functionality at the time we merge a PR. In those cases, it is sometimes good practice to leave an indication that something needs to be fixed later in the code. This can be done by putting a "tag" string in a comment. This allows us to find the places we need to fix again later. Currently, we use two "standard" tags in Theia:

* `@stubbed`
   This tag is used in VS Code API implementations. Sometimes we need an implementation of an API in order for VS Code extensions to start up correctly, but we can't provide a proper  implementation of the underlying feature at this time. This might be because a certain feature has no corresponding UI in Theia or because we do not have the resources to provide a proper implementation.
Using the `@stubbed` tag in a JSDoc comment will mark the element as "stubbed" on the [API status page](https://eclipse-theia.github.io/vscode-theia-comparator/status.html)
* `@monaco-uplift`
   Use this tag when some functionality can be added or needs to be fixed when we move to a newer version of the monaco editor. If you know which minimum version of Monaco we need, you can add that as a reminder.
