---
title: "Set up single sign-on"
description: "Add your organization's login system as a sign-in provider for one domain, verify that you own the domain, and change or delete the provider later."
type: how-to
tags: [admin, sso, sign-in, security]
related: [admin/manage-members, admin/guests, account/sign-in-with-sso]
order: 55
updated: 2026-12-22
---

Single sign-on (SSO) lets the people on one email domain sign in to Eigen through your organization's own login system, such as authentik or Keycloak. You add the login system as a sign-in provider and verify the domain with a DNS record. Then admins choose which existing members may use SSO, and someone on the domain without an account gets one at their first SSO sign-in. Admins and the owner always sign in with a password.

Only the server owner can do this, from **Single sign-on** in the [Admin](/admin) sidebar. How people sign in is in [Sign in with SSO](/support/account/sign-in-with-sso).

## Prepare your login system

At your login system, create an OpenID Connect client for Eigen that uses a client secret. Keep its client ID, client secret, and issuer address at hand.

<div class="eigen-callout">

Set up the login system so nobody can sign in to someone else's account:

- Give each person an ID that is never given to anyone else, such as authentik's default hashed user ID. A username or an email address won't do.
- Don't let people choose or change their own email address there.
- Let only the people who should use Eigen use the client.
- Send account recovery mail to an address outside Eigen, or let only admins reset passwords there.

</div>

### Keycloak

- Set `KC_HOSTNAME` to Keycloak's public https address, and use the realm's address on it as the **Issuer**, such as `https://login.acme.com/realms/acme`.
- In the realm's user profile, let only admins edit the `email` attribute.
- Keep user registration off for the realm.

## Add a sign-in provider

1. On the [**Single sign-on**](/admin/sso) page, click the **+** button (**Add sign-in provider**).
2. Fill in the fields:
   - **Domain**: the domain of the people's email addresses at your login system, such as `acme.com`. It isn't the domain your login system or Eigen runs on. People whose address is on another domain can't sign in with SSO.
   - **Issuer**: the issuer address of the client, such as `https://login.acme.com/application/o/eigen/`.
   - **Client ID** and **Client secret**: copied from the client.
3. Click **Add**. The new provider opens.
4. Copy the **Redirect address** and add it to the client at your login system.

A domain has one provider. The login system's addresses must use https. When your login system is on a private network, Eigen names the setting it needs, and whoever runs the server adds the login system's origin to `EIGEN_SSO_PRIVATE_ORIGINS` and runs `./eigen setup` again.

## Verify the domain

A new provider shows **Not verified** until you verify the domain.

1. Open the provider on the [**Single sign-on**](/admin/sso) page.
2. Under **Verify the domain**, copy the **Name** and the **Value**, and add a TXT record with them in the DNS settings of the provider's domain.
3. Click **Check record**. If the record doesn't show yet, wait a little and try again.

Once the check passes, the provider shows **Verified**. Admins can now [allow single sign-on](/support/admin/manage-members#allow-single-sign-on) for existing members on the domain. Whoever runs the server can also let your login system [add and remove people](/support/self-hosting/add-and-remove-people-with-scim) on it.

### Guests on the domain

Once a domain is verified, its addresses belong to members. If there are guests with an address on the domain, the provider lists them, and verifying deletes their guest accounts. Eigen names them and asks first: click **Delete** to go ahead.

## Add a member who signs in with SSO

To share files with someone before their first sign-in, an admin creates their account ahead of time.

1. On the [**Users**](/admin/users) page, click the **+** button in the toolbar.
2. Fill in **Name**, up to 100 characters. In **Username or email**, type the person's whole address on the verified domain, such as `anna@acme.com`.
3. Leave **Role** at **Member**, and leave **Signs in with SSO only** on.
4. Click **Create**.

The account has no password. Whoever signs in first through SSO with that address gets it, which is why people must not be able to change their own email address at your login system.

To give the member a password instead, turn the switch off. They can use SSO once an admin [allows single sign-on](/support/admin/manage-members#allow-single-sign-on) for them.

## Change the client secret

When the secret at your login system expires or you make a new one, give Eigen the new one.

1. Open the provider on the [**Single sign-on**](/admin/sso) page.
2. Click the key icon (**Change client secret**) in the toolbar.
3. Paste the new secret into **Client secret** and click **Save**.

The verified domain and the members admins allowed stay as they are.

## Delete a provider

To change a provider's domain or issuer, delete it and add it again.

1. Open the provider on the [**Single sign-on**](/admin/sso) page.
2. In the **Danger zone**, click **Delete provider**.
3. Read the confirmation and click **Delete**.

Members on the domain keep their accounts, and anyone signed in through the provider is signed out. Someone who signed in with SSO, or who was added without a password, has no Eigen password, so they need an admin to [reset their password](/support/admin/manage-members#reset-a-members-password) before they can sign in from a browser again.

If you add the provider again, you verify the domain with a new TXT record, and admins allow existing members again.
