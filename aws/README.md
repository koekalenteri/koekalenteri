## Manual data migration example

### get

aws dynamodb scan --table-name event-table-v2-koekalenteri-dev --output json | jq "{ \"event-table-v3-koekalenteri-dev\": [ .Items[] | { PutRequest: { Item: . } } ] }" > kokeet.json

aws dynamodb query --table-name event-table-v3-koekalenteri-prod --key-condition-expression "id = :id" --expression-attribute-values '{":id":{"S":"zGBgx67eq7"}}'  --output json | jq "{ \"event-table-v3-koekalenteri-dev\": [ .Items[] | { PutRequest: { Item: . } } ] }" > sm24.json

aws dynamodb query --table-name event-registration-table-koekalenteri-prod --key-condition-expression "eventId = :id" --expression-attribute-values '{":id":{"S":"qM0H5WG_5C"}}' --output json | jq "{ \"event-registration-table-koekalenteri-dev\": [ .Items[] | { PutRequest: { Item: . } } ] }" > ilmot.json

## change emails

jq 'walk(if type == "object" and has("email") then .email.S="user@exmaple.com" else . end)' ilmot.json > ilmot-fix.json

### split to 25 record chunks (max for batch-write-item, duh!)

node split.js kokeet.json

### put

aws dynamodb batch-write-item --request-items file://kokeet0.json
...

## GitHub deploy role (OIDC)

`github-deploy-role.yaml` is the role the release workflow deploys with, assumed through GitHub's
OIDC federation by the jobs that run under the `dev`, `test` or `prod` deployment environment
(KOE-1349). Its `RoleArn` output is the repository secret `AWS_DEPLOY_ROLE_ARN`. Its permissions are
written out in the template (KOE-1572) and keep the deploy to the `koekalenteri-dev`, `-test` and
`-prod` stacks and their resources.

Merging a change to the template changes nothing in AWS: an administrator deploys it by hand. Deploy it
from `origin/main`, or, before a merge that needs it, from that branch rebased on `origin/main`
(`origin/<branch>` in the command). An older template drops the parameters it does not have, and what
they required, without a word. Outside the last section, give no parameter overrides: a parameter left
out keeps the value the stack has, and `ProviderExists` must stay `false`, because this stack owns the
account's OIDC provider.

```sh
git fetch origin && git show origin/main:aws/github-deploy-role.yaml > "$TMPDIR/github-deploy-role.yaml" &&
  aws cloudformation deploy --region eu-north-1 --stack-name koekalenteri-github-deploy \
    --template-file "$TMPDIR/github-deploy-role.yaml" --capabilities CAPABILITY_NAMED_IAM
```

A merge needs it first when a change in `template/` or a workflow needs a right the role or the boundary
does not have. Two tests fail on one:

- `src/lambda/deployRole.test.ts`: the role has its actions on Amplify, API Gateway and Cognito one by
  one (KOE-1612). Without the new one, the deploy of the change is refused.
- `src/lambda/stackBoundary.test.ts`: a grant to a function or another role of the stacks must be in
  `StackBoundary`. Without it the stack deploys, and IAM refuses the calls.

A stack update or rollback run with this role cannot delete the user pool or the Amplify app.

### When a deploy is refused

A deploy that lacks an action fails with `AccessDenied`, which names it, in the job's log or the stack's
events. A deploy calls only what it changes, so a missing action may show up only when that resource
changes. The stack rolls back with the same role, so the rollback can be refused too.

1. Add the action to the template and to the table of `src/lambda/deployRole.test.ts` on a branch rebased
   on `origin/main`, and deploy the template from the branch with the command above.
2. If the stack is in `UPDATE_ROLLBACK_FAILED`, finish its rollback with administrator credentials, here
   for dev:

   ```sh
   aws cloudformation continue-update-rollback --region eu-north-1 --stack-name koekalenteri-dev
   ```

3. Merge the branch, which deploys dev. For test and prod, re-run the refused deploy.

### The permissions boundary of the stacks' roles

The same template holds `koekalenteri-stack-boundary`, the managed policy every role of the stacks
carries as its permissions boundary (KOE-1612): a role can do only what both its own policies and the
boundary allow. The boundary has no IAM or STS action, and the deploy role cannot edit it. It is one
policy for the three stacks, so it does not keep them apart.

With the parameter `RequireBoundary` at `true`, the deploy role can create and change only roles that
carry the boundary, and cannot take it off. With `false`, the default, the templates still attach it
but nothing requires it, and the deploy role's policies are a guard against mistakes, not a security
boundary.

Once it is required, only a version that has the boundary change deploys, to any of the stacks: an
older one would take the boundary off the roles, as it does while nothing requires it. A hotfix starts
from a version that has it, and a branch dispatched to test is rebased on one.

If an older version must go out all the same, first run the command of the next section with
`RequireBoundary=false`. Afterwards deploy a version that has the boundary to that stack, and take it
into use again as below.

Take a grant out of the boundary, or narrow one, only when no stack runs a version that was deployed
with the boundary and still uses it. Until then `STILL_DEPLOYED` in `src/lambda/stackBoundary.test.ts`
names it. A version from before the boundary does not count: its roles have none.

### Taking the written-out actions and the boundary into use

One deploy of the template does both, once, after the production release that contains the boundary.
Until that release, do not deploy the template from `origin/main` or a branch rebased on it: every
deploy of it narrows the role to the written-out actions.

**Before that release**, try on dev that the functions can read their encrypted parameters under the
boundary, which is concluded from the documentation:

- Kennelliitto (`KL_API_UID` and `KL_API_PWD`): look up a dog that is not in the calendar yet, more
  than an hour after a deploy. A running function keeps these parameters for that long.
- Paytrail (`koekalenteri-dev-PAYTRAIL_MERCHANT_ID` and `koekalenteri-dev-PAYTRAIL_SECRET`): start a
  payment with a function started after a deploy. A running function keeps these parameters for as
  long as it lives, so check in the payment function's log that the request went to a log stream that
  began, with an `INIT_START` line, after the deploy.

**Before the deploy**, check that no role of the three stacks is without the boundary. It only reads,
and takes about a minute:

```sh
aws iam list-roles --profile koekalenteri-agent --query "Roles[].RoleName" --output text \
  | tr '\t' '\n' | grep -E '^koekalenteri-(dev|test|prod)-' \
  | xargs -n 1 -P 4 aws iam get-role --profile koekalenteri-agent --output text \
      --query "Role.[RoleName, PermissionsBoundary.PermissionsBoundaryArn]" --role-name \
  | awk '{ split($1, name, "-"); sub(".*/", "", $2); print name[2], $2 }' | sort | uniq -c
```

It must print three lines, the number of roles of `dev`, `prod` and `test`, each with
`koekalenteri-stack-boundary`. A line with `None` counts roles without it.

**The deploy**, the administrator's only step:

```sh
git fetch origin && git show origin/main:aws/github-deploy-role.yaml > "$TMPDIR/github-deploy-role.yaml" &&
  aws cloudformation deploy --region eu-north-1 --stack-name koekalenteri-github-deploy \
    --template-file "$TMPDIR/github-deploy-role.yaml" --capabilities CAPABILITY_NAMED_IAM \
    --parameter-overrides RequireBoundary=true
```

**After it**, check that it took effect. This only reads too:

```sh
policy=$(aws iam list-policies --profile koekalenteri-agent --scope Local --output text \
  --query "Policies[?PolicyName=='koekalenteri-github-deploy-iam'].Arn")
version=$(aws iam get-policy --profile koekalenteri-agent --policy-arn "$policy" \
  --query Policy.DefaultVersionId --output text)
aws iam get-policy-version --profile koekalenteri-agent --policy-arn "$policy" --version-id "$version" \
  --output json --query "PolicyVersion.Document.Statement | {
    wholeServices: [].Action | [] | [?ends_with(@, ':*')],
    startsTheBuild: contains([].Action | [], 'amplify:StartJob'),
    boundaryRequired: !contains([].Sid, 'StackRoleBoundaryRemoval')}"
```

`wholeServices` must be an empty list, and `startsTheBuild` and `boundaryRequired` `true`.

The next push to `main` that deploys dev is the trial. Test and prod follow in the ordinary order.

**The way back** is the version of the template before the written-out actions, without the requirement.
`<commit>` is the commit that wrote them out, found with
`git log --oneline origin/main -- aws/github-deploy-role.yaml`:

```sh
git show '<commit>^:aws/github-deploy-role.yaml' > "$TMPDIR/github-deploy-role.yaml" &&
  aws cloudformation deploy --region eu-north-1 --stack-name koekalenteri-github-deploy \
    --template-file "$TMPDIR/github-deploy-role.yaml" --capabilities CAPABILITY_NAMED_IAM \
    --parameter-overrides RequireBoundary=false
```

It also drops every later change to the template.

## The agents' read-only user

`agent-read-user.yaml` is the user `koekalenteri-agent`, which agents read the account with. It reads
the configuration, metrics and alarms of all three stacks, and the function logs and the trial data of
dev, with the contact details that dev's events and entries hold. It cannot change anything, and it is
refused the tables and function logs of test and prod (the functions log the rows they write), dev's
user, user link, judge, official and email suppression tables, parameter and secret values, the
functions' environment variables, the stack events, which carry them too, and the files in the buckets.
It may list the file names of dev's access log bucket, `koekalenteri-dev-bucket-logs`
(`event-attachment-logs`, the time and a random part each), but not open the files. Dev's logs hold the
rows the functions write one at a time, so a user, a judge or a suppressed address written in dev is
seen there although its table is refused.
Deploy it by hand with administrator credentials, as a stack of its own:

```sh
aws cloudformation deploy --region eu-north-1 --stack-name koekalenteri-agent-read \
  --template-file aws/agent-read-user.yaml --capabilities CAPABILITY_NAMED_IAM
```

Then give the user a console password and an MFA device in the IAM console. It gets no access key: sign
in with `aws login`, which keeps short-lived credentials in a profile of their own, and choose
`koekalenteri-agent` in the browser:

```sh
aws login --profile koekalenteri-agent --region eu-north-1
```

Agents use it with `AWS_PROFILE=koekalenteri-agent`. A command that names no profile runs with the
default one, so do not leave an administrator signed in there.
