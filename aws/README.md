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
`-prod` stacks and their resources. A change to the template is deployed by hand with administrator
credentials and no parameter overrides: a parameter left out keeps the value the stack has, and
`ProviderExists` must stay `false`, because this stack owns the account's OIDC provider. Merging it
changes nothing in AWS. Take the template from `origin/main`, whatever the checkout holds: a template
without a parameter drops the parameter, and what it required, without a word.

```sh
git fetch origin
git show origin/main:aws/github-deploy-role.yaml > "$TMPDIR/github-deploy-role.yaml"
aws cloudformation deploy --region eu-north-1 --stack-name koekalenteri-github-deploy \
  --template-file "$TMPDIR/github-deploy-role.yaml" --capabilities CAPABILITY_NAMED_IAM
```

### The actions on Amplify, API Gateway and Cognito

The role has the actions on these services one by one, not `amplify:*` and the like (KOE-1612). A
resource type or a workflow call that needs another one fails `src/lambda/deployRole.test.ts`: add the
action to the template and deploy it by hand **before** the merge, from the branch rebased on
`origin/main` (its name in place of `origin/main` above), or the deploy of the change fails.

It is taken into use in this order. The commands that change something in AWS have not been tried.

1. Do it after a production release, not right before one, so that there is time to try it on dev and
   test. Deploy the template from `origin/main` with the commands above.
2. Check that it took effect:

   ```sh
   policy=$(aws iam list-policies --scope Local --output text \
     --query "Policies[?PolicyName=='koekalenteri-github-deploy-iam'].Arn")
   version=$(aws iam get-policy --policy-arn "$policy" --query Policy.DefaultVersionId --output text)
   aws iam get-policy-version --policy-arn "$policy" --version-id "$version" --output json --query \
     "PolicyVersion.Document.Statement[].Action | [] | {wholeServices: [?ends_with(@, ':*')], startsTheBuild: contains(@, 'amplify:StartJob')}"
   ```

   `wholeServices` must be an empty list and `startsTheBuild` `true`. Before the change they are the four
   services and `false`.
3. Deploy dev as the trial: re-run all jobs of the newest `CI` run on `main` that deployed both the
   backend and the frontend, or let the next such push deploy it. The whole run must be green, the
   frontend deploy included.
4. Then test (`RELEASE.md`), and prod last, with its next release.

A deploy calls only what it changes: a stack with no changes tries little more than the frontend build.
The first change to a user pool, an API or the Amplify app after this can therefore still lack an action.

A deploy that lacks an action fails with `AccessDenied`, which names it, in the job's log or the stack's
events. The stack then rolls back with the same role, and the rollback may lack one too. Then:

1. Put the previous version of the template back. This lists the commits that changed it, newest first:

   ```sh
   git log --oneline origin/main -- aws/github-deploy-role.yaml
   ```

   Take the version before the commit that wrote out the actions, with its hash for `<commit>`, and
   deploy it with the `aws cloudformation deploy` command above:

   ```sh
   git show '<commit>^:aws/github-deploy-role.yaml' > "$TMPDIR/github-deploy-role.yaml"
   ```

   The check of step 2 then prints what it did before the change.
2. If the stack is in `UPDATE_ROLLBACK_FAILED`, finish its rollback, here for dev:

   ```sh
   aws cloudformation continue-update-rollback --region eu-north-1 --stack-name koekalenteri-dev
   ```

3. Add the action to the template and its test, and start again from the first list.

The role cannot delete a user pool (`cognito-idp:DeleteUserPool`) or the Amplify app
(`amplify:DeleteApp`): no update of a stack needs it, and what they hold cannot be rebuilt from the
repository. If the first deploy of a new stack fails after it created them, delete that stack with
administrator credentials.

### The permissions boundary of the stacks' roles

The same template holds `koekalenteri-stack-boundary`, the managed policy every role of the stacks
carries as its permissions boundary (KOE-1612): a role can do only what both its own policies and the
boundary allow. The boundary has no IAM or STS action, and the deploy role cannot edit it. It is one
policy for the three stacks, so it does not keep them apart.

With the parameter `RequireBoundary` at `true`, the deploy role can create and change only roles that
carry the boundary, and cannot take it off. With `false`, the default, the templates still attach it
but nothing requires it, and the deploy role's policies are a guard against mistakes, not a security
boundary.

It is taken into use in this order:

1. **Before the change that attaches the boundary is merged**, rebase its branch on `origin/main` and
   deploy the template from it with the commands above, the branch in place of `origin/main`. It creates the policy and requires nothing, so
   every stack deploys as before. A stack that names a policy that does not exist fails to deploy and
   rolls back.
   From here until the merge, deploy the template only from that branch: `main` does not have the
   policy yet, and would remove it.
2. Merge, which deploys dev.
3. **Before a prod release**, try on dev that the functions can read their encrypted parameters. That
   they can under the boundary is concluded from the documentation, not tried.
   - Kennelliitto (`KL_API_UID` and `KL_API_PWD`): look up a dog that is not in the calendar yet, more
     than an hour after the deploy. A running function keeps these parameters for that long.
   - Paytrail (`koekalenteri-dev-PAYTRAIL_MERCHANT_ID` and `koekalenteri-dev-PAYTRAIL_SECRET`): start a
     payment with a function started after the deploy. A running function keeps these parameters for as
     long as it lives, so check in the payment function's log that the request went to a log stream that
     began, with an `INIT_START` line, after the deploy.
4. Let test and prod be deployed in their usual order.
5. **Once all three have been deployed with it**, and right before requiring it, check that none of
   their roles is left without it. This must print nothing:

   ```sh
   aws iam get-account-authorization-details --filter Role --output text \
     --query "RoleDetailList[].[Arn, PermissionsBoundary.PermissionsBoundaryArn]" \
     | grep -E ':role/koekalenteri-(dev|test|prod)-' | grep -v ':policy/koekalenteri-stack-boundary$'
   ```

   Then require it:

   ```sh
   git fetch origin
   git show origin/main:aws/github-deploy-role.yaml > "$TMPDIR/github-deploy-role.yaml"
   aws cloudformation deploy --region eu-north-1 --stack-name koekalenteri-github-deploy \
     --template-file "$TMPDIR/github-deploy-role.yaml" --capabilities CAPABILITY_NAMED_IAM \
     --parameter-overrides RequireBoundary=true
   ```

Between steps 2 and 5 a version from before the boundary, such as a hotfix of the current prod version
or a branch dispatched to test, still deploys to any of the stacks, and takes the boundary off the
roles of a stack that had it.

Once it is required, only a version that has the boundary change deploys, to any of the stacks: an
older one would take the boundary off the roles. A hotfix starts from a version that has it, and a
branch dispatched to test is rebased on one.

If an older version must go out all the same, run the last commands with `RequireBoundary=false` first,
with the template from `origin/main` and not from the older version. Afterwards deploy a version that has the boundary to that
stack, run the check of step 5 again, and set `RequireBoundary=true` again.

A new grant in `template/` that the boundary does not cover fails `src/lambda/stackBoundary.test.ts`.
Add it to `StackBoundary` and deploy the template by hand **before** the merge: the stack would deploy
without it, and IAM would refuse the calls. Take a grant out of the boundary, or narrow one, only when
no stack runs a version that was deployed with the boundary and still uses it. Until then the test's
`STILL_DEPLOYED` names it. A version from before the boundary does not count: its roles have none.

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
