---
title: "Add and remove people from your login system"
description: "Let your login system create Eigen accounts for new people and lock out the people you disable there, over SCIM."
type: how-to
category: Maintenance
tags: [self-hosting, sso, scim, authentik, members, deactivate]
related: [admin/single-sign-on, admin/manage-members]
order: 117
updated: 2026-12-29
---

Your organization's login system can keep Eigen's members in step with it over SCIM 2.0. A person it lets into Eigen gets an account before their first sign-in. A person you disable there is locked out of Eigen without an admin clicking **Deactivate**. What happens when you delete someone there depends on your login system: with Pocket ID, [disable them first](#in-pocket-id). This works for people whose address is on a domain you [set up for single sign-on](/support/admin/single-sign-on), so do that first.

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

## Connect your login system

In your login system, add one SCIM connection for the application you made for Eigen, even if your people are on two domains. If you made an application for each domain, connect one of them and bind it to the people of both.

1. Enter the address above as its URL and the key as its bearer token.
2. Send people only, not groups or service accounts. Eigen refuses every group.
3. Reach only the people who use Eigen. Leave out Eigen's owner and admins: Eigen never changes their accounts, and refuses every change for them.

Every person in your login system needs their own email address. Two people with one address share one account in Eigen, and removing either one locks it.

<div class="eigen-callout">

Eigen's SCIM connection is tested with authentik, but not with Pocket ID or Microsoft Entra ID yet. What this article says about Pocket ID comes from reading its code. If you use any login system other than authentik, test it before you rely on it. Disable two people: one whose Eigen account your login system created, and one who already had an account. Wait for its next sync, about 40 minutes with Entra ID, and check in Admin that Eigen deactivated both.

</div>

### In authentik

1. Create a SCIM provider. Enter the address above as its URL and the key as its token.
2. Turn on **Exclude service accounts**.
3. Create a SCIM property mapping whose expression is only this line. Under **Group Property Mappings**, remove the default mapping and select this one alone, so authentik sends no groups at all:

   ```python
   raise SkipObject
   ```

4. In the application you made for Eigen, add the SCIM provider under **Backchannel Providers**.
5. Bind that application only to the people who use Eigen.

A person Eigen refuses, such as an admin, shows as a warning in that sync's task log under **System Tasks**. The provider's last sync status still says **Successful**.

Deleting an Eigen admin in authentik gives no warning, and their Eigen account stays active. [Deactivate them](/support/admin/manage-members#deactivate-a-member) in Admin yourself.

authentik treats everyone the application no longer reaches as removed. A wrong binding, such as one group swapped for another, locks out every person it leaves out at authentik's next full sync, and mail to their addresses is refused until an admin reactivates them. Check the binding before you save it.

### In Pocket ID

Pocket ID doesn't tell Eigen when you delete someone, or when you take them out of the groups that may use Eigen. Their Eigen account stays active, and so do their app passwords. When someone leaves, disable them first:

1. In Pocket ID, disable the person. Leave them in their groups for now.
2. Wait for Pocket ID's next sync, usually about five minutes and at most an hour.
3. In Eigen, open the [**Users**](/admin/users) page in Admin and check that the person is deactivated: their name is struck through. If it isn't, [deactivate them](/support/admin/manage-members#deactivate-a-member) there.
4. In Pocket ID, delete the person.

Deactivate someone in Eigen's Admin yourself when you already deleted them in Pocket ID, when you only took them out of a group, or when Pocket ID doesn't let you disable them, such as people from an LDAP directory.

## What changes in Eigen

- **A new person** gets an account with the display name your login system sends. They sign in with **Sign in with SSO**, and their account has no Eigen password.
- **A person you disable in your login system** is deactivated in Eigen, as with **Deactivate** in Admin. They are signed out everywhere, and their app passwords stop working. Their files and mail stay. See [Deactivate a member](/support/admin/manage-members#deactivate-a-member).
- **A person you delete in your login system, or take out of the application there,** is deactivated in Eigen too with authentik, but not with [Pocket ID](#in-pocket-id). authentik passes on a disable or delete within seconds, but someone you only take out of the application waits for its next full sync, up to four hours later. To lock someone out at once, disable them.
- **An account you delete in Eigen** comes back as a new, empty account the next time your login system sends that person to Eigen. To remove someone for good, take them out of the application in your login system first.
- **Bringing someone back** stays in Admin. Enabling a person again in your login system doesn't reactivate them: an admin [reactivates them](/support/admin/manage-members#deactivate-a-member).

A person who already has an Eigen account keeps it, and their [single sign-on](/support/admin/manage-members#allow-single-sign-on) stays as an admin set it.

## When someone's name or address changes

Eigen keeps the name and address each account has. A name someone changes in your login system doesn't change their name in Eigen.

What a new address does in authentik depends on whether the person has signed in with SSO yet:

- **Before their first sign-in**, a new person gets a second account at the new address, and that is the one they sign in to. The unused account keeps the old address. You can [delete it in Admin](/support/admin/manage-members#remove-a-member).
- **After their first sign-in with SSO**, they keep their account, with the old address in Eigen. **Sign in with SSO** still opens it, as long as the new address is on the same domain. On another domain you set up, they get a second account at their next sign-in, and disabling the person locks both, unless you changed the **Subject mode** of a provider in authentik.
