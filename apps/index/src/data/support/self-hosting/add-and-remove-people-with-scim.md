---
title: "Add and remove people from your login system"
description: "Let authentik create Eigen accounts for new people and lock out the people you disable or remove there, over SCIM."
type: how-to
category: Maintenance
tags: [self-hosting, sso, scim, authentik, members, deactivate]
related: [admin/single-sign-on, admin/manage-members]
order: 117
updated: 2026-12-21
---

When your organization's login system is authentik, it can keep Eigen's members in step with it over SCIM. A person it lets into Eigen gets an account before their first sign-in. A person you disable or remove there is locked out of Eigen without an admin clicking **Deactivate**. This works for people whose address is on a domain you [set up for single sign-on](/support/admin/single-sign-on), so do that first. Login systems that change a person with a partial update instead of sending the whole person, such as Microsoft Entra ID, can't deactivate anyone in Eigen yet.

## Turn it on in Eigen

1. Make a key on the server:

   ```bash
   openssl rand -hex 32
   ```

2. Add it to `.env.production` in the install folder:

   ```bash
   EIGEN_SCIM_TOKEN=<your key>
   ```

3. Restart Eigen, so it reads the key:

   ```bash
   ./eigen restart
   ```

Your login system now reaches Eigen at `https://<your domain>/eigen/scim/v2`, with the key as a bearer token. To turn it off again, remove the line and run `./eigen restart`.

## Connect authentik

1. In authentik, create a SCIM provider. Enter the address above as its URL and the key as its token.
2. Turn on **Exclude service accounts**.
3. Eigen takes people, not groups. Create a SCIM property mapping whose expression is only this line. Under **Group Property Mappings**, remove the default mapping and select this one alone, so authentik sends no groups at all:

   ```python
   raise SkipObject
   ```

4. In the application you made for Eigen, add the SCIM provider under **Backchannel Providers**.
5. Bind that application only to the people who use Eigen. Leave out Eigen's owner and admins: Eigen never changes their accounts, and authentik would log a warning for each of them at every sync.

Every person in your login system needs their own email address. Two people with one address share one account in Eigen, and removing either one locks it.

<div class="eigen-callout">

authentik treats everyone the application no longer reaches as removed. A wrong binding, such as one group swapped for another, locks out every person it leaves out at authentik's next full sync, and mail to their addresses is refused until an admin reactivates them. Check the binding before you save it.

</div>

## What changes in Eigen

- **A new person** gets an account with the name authentik sends. They sign in with **Sign in with SSO**, and their account has no Eigen password.
- **A person you disable, delete, or take out of the application** is deactivated, as with **Deactivate** in Admin. They are signed out everywhere, and their app passwords stop working. Their files and mail stay. See [Deactivate a member](/support/admin/manage-members#deactivate-a-member).
- **An account you delete in Eigen** comes back as a new, empty account the next time authentik sends a change for that person. To remove someone for good, take them out of the application in authentik first.
- **Bringing someone back** stays in Admin. Enabling a person again in authentik doesn't reactivate them: an admin [reactivates them](/support/admin/manage-members#deactivate-a-member).

Eigen keeps the name and address each member has. A name someone changes in authentik doesn't change their name in Eigen. A person who already has an Eigen account keeps it, and their [single sign-on](/support/admin/manage-members#allow-single-sign-on) stays as an admin set it.
