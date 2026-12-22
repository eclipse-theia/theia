# Contributing to Eclipse Theia

Theia is a young open-source project with a modular architecture. One of the
goals is to make sure that we can customize and enhance any Theia application
through extensions.  So while the main Theia repository contains some common
functionality for IDE-like applications, like a file system or a navigator
view, most functionality doesn't necessarily need to be put into the core
repository but can be developed separately.

## How Can I Contribute?

In the following some of the typical ways of contribution are described.

### Asking Questions

It's totally fine to ask questions by opening an issue in the Theia GitHub
repository. We will close it once it's answered and tag it with the 'question'
label. Please check if the question has been asked before there or on [Stack
Overflow](https://stackoverflow.com).

### Reporting Bugs

If you have found a bug, you should first check if it has already been filed
and maybe even fixed. If you find an existing unresolved issue, please add your
case. If you could not find an existing bug report, please file a new one. In
any case, please add all information you can share and that will help to
reproduce and solve the problem.

### Reporting Feature Requests

If you have an idea, check whether a feature request already exists. Join the
discussion there or [open a feature request](https://github.com/eclipse-theia/theia/issues/new?template=feature_request.md).
Describe the problem and give a concrete example of how the feature would help.
If you plan to implement it, [discuss the change first](#discussing-changes-before-implementation).

### Pull Requests

#### Discussing Changes Before Implementation

For substantial changes, **discuss your proposal in a GitHub issue and wait
for the project team to agree on the general direction before starting
implementation or opening a pull request (PR), including a draft**. This
applies to everyone, including committers. It helps
avoid duplicate work and gives the team a chance to flag design or maintenance
concerns early.

Examples include new features, major enhancements, architectural changes,
large refactorings, breaking API changes and changes that add significant
maintenance work or new dependencies.

Use an existing issue or [open a feature request](#reporting-feature-requests).
Explain the use case, what you plan to change and how you would approach it.
Opening an issue alone is not enough. Link the discussion in your PR.
Maintainers may [close a PR without a detailed review](doc/pull-requests.md#closing-pr-reasons)
if you skip this discussion.

Small, self-contained changes such as straightforward bug fixes, documentation
improvements and minor corrections generally do not require prior discussion.
When in doubt, ask in an issue first.

#### Pull Request Limits

To keep the review workload manageable, contributors without write access can
have at most **5 open PRs at a time**, including drafts.

If you reach the limit, please focus on addressing feedback and completing
your open PRs. Do not combine unrelated changes in one PR to get around the
limit.

#### Opening a Pull Request

Follow the [pull request guidelines](doc/pull-requests.md) when opening or reviewing a PR.

AI-powered tools may support the review of pull requests. See the
[review flow](doc/pull-requests.md#review-flow) for details.

## Coding Guidelines

We follow the coding guidelines described
[here](doc/coding-guidelines.md).

## Eclipse Contributor Agreement

Before your contribution can be accepted by the project team contributors must
electronically sign the Eclipse Contributor Agreement (ECA).

* <https://www.eclipse.org/legal/ECA.php>

Use the email address of your Eclipse Foundation account as the author email
of your commits, otherwise the ECA check fails. The ECA also covers the
Developer Certificate of Origin (DCO), so your commits do not need a
`Signed-off-by` line.

For more information, please see the Eclipse Committer Handbook:
<https://www.eclipse.org/projects/handbook/#resources-commit>
