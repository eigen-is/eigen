---
title: "Set up single sign-on"
description: "Add your organization's login system as a sign-in provider for one domain, verify that you own the domain, and change or delete the provider later."
type: how-to
tags: [admin, sso, sign-in, security]
related: [admin/manage-members, admin/guests, account/sign-in-with-sso]
order: 55
updated: 2026-12-08
---

Single sign-on (SSO) connects Eigen to your organization's own login system, such as authentik or Keycloak, for the people on one email domain. You add the login system as a sign-in provider, then verify that the domain is yours with a DNS record. Admins then choose which existing members may use SSO. Someone on the domain who has no account yet gets one at their first SSO sign-in. People sign in with **Sign in with SSO** on the login page: see [Sign in with SSO](/support/account/sign-in-with-sso). Admins and the owner always sign in with a password.

Only the server owner can do this. To open the page, sign in as the owner, go to [Admin](/admin), and click **Single sign-on** in the sidebar.

## Prepare your login system

At your login system, create an OpenID Connect client for Eigen that uses a client secret. Keep its client ID, its client secret, and its issuer address at hand.

The login system must give each person an ID that it never gives to anyone else, such as authentik's default hashed user ID. A username or an email address won't do: a new person who is given an old one would sign in to the old person's account.

Everyone your login system lets use this client, with an address on the domain, can sign in to Eigen once an admin allows them, and a new address becomes a new member at its first sign-in, with no admin step. So let only the people who should use Eigen use the client. People must also not be able to choose or change their own email address there: someone who enters a member's address could sign in to that member's account once an admin allows SSO for it.

Check where your login system sends its account recovery mail. If it goes to the member's Eigen mailbox, someone still signed in to Eigen in an old browser window could reset the password at the login system and sign in with it. So send recovery mail to another address, or let only admins reset passwords there.

### Keycloak

- Set `KC_HOSTNAME` to Keycloak's public https address, and use the realm's address on it as the **Issuer**, such as `https://login.acme.com/realms/acme`. A slash at the end makes no difference.
- Keycloak lets people edit their own email address by default. In the realm's user profile, let only admins edit the `email` attribute.
- Keep user registration off for the realm, so nobody makes their own account.

## Add a sign-in provider

1. On the [**Single sign-on**](/admin/sso) page, click the **+** button (**Add sign-in provider**) in the toolbar.
2. Fill in the fields:
   - **Domain**: the domain of the people's email addresses, such as `acme.com`.
   - **Issuer**: the issuer address of the client, such as `https://login.acme.com/application/o/eigen/`, or the address of its OpenID configuration. Eigen reads the login system's settings from it.
   - **Client ID** and **Client secret**: copied from the client.
3. Click **Add**. The new provider opens.
4. Copy the **Redirect address** and add it to the client at your login system.

A domain can have one provider. If it already has one, Eigen says so under **Domain**. If Eigen can't read the login system's settings, the message names the address it tried, so you can check the issuer.

The issuer and the addresses Eigen uses from the login system's settings must use https. When your login system is on a private network, or one of its addresses doesn't use https, Eigen refuses it and names the setting it needs: whoever runs the server lists the login system's origin, such as `https://auth.home.lan`, in `EIGEN_SSO_PRIVATE_ORIGINS` and runs `./eigen setup` again.

## Verify the domain

A new provider shows **Not verified** until you verify the domain.

1. Open the provider on the [**Single sign-on**](/admin/sso) page.
2. Under **Verify the domain**, copy the **Name** and the **Value**, and add a TXT record with them in your domain's DNS settings.
3. Click **Check record**.

If the record doesn't show yet, Eigen says "The DNS record is not there yet. A change can take a while to show." Wait a little and click **Check record** again.

Once the check passes, the provider shows **Verified**. Admins can then allow existing members on that domain to use SSO from the **Users** page: see [Allow single sign-on](/support/admin/manage-members#allow-single-sign-on).

### Guests on the domain

Once a domain is verified, its addresses belong to members, so nobody on it can be a guest. If guests with an address on the domain exist, the provider lists them under **Verify the domain**, and the check deletes their guest accounts.

When you click **Check record**, Eigen names the guests it will delete and asks first. Click **Delete** to check the record and delete them. A guest who signs in on the domain while you read the list is deleted too.

## Add a member who signs in with SSO

An admin can create an account on a verified domain before the person's first sign-in, for example to share files with them on their first day. Admins do this on the [**Users**](/admin/users) page.

1. On the [**Users**](/admin/users) page, click the **+** button in the toolbar.
2. Fill in **Name**. In **Username or email**, type the person's whole address on the verified domain, such as `anna@acme.com`.
3. Leave **Role** at **Member**, and leave **Signs in with SSO only** on.
4. Click **Create**.

The account has no password. The first SSO sign-in with that address opens it. Without a password, the part of the address before the @ may only use letters, digits, dots, hyphens and underscores, such as `anna.berg@acme.com`, since single sign-on refuses any other address. So whoever signs in first with that address gets the account: make sure your login system doesn't let people change their own email address.

Admins always sign in with a password, so for the **Admin** role the switch doesn't show and the dialog asks for a password. To give a member a password instead, turn the switch off. They then sign in with that password, and can use SSO once an admin [allows single sign-on](/support/admin/manage-members#allow-single-sign-on) for them.

## Change the client secret

When the secret at your login system expires or you make a new one, give Eigen the new one.

1. Open the provider on the [**Single sign-on**](/admin/sso) page.
2. Click the key icon (**Change client secret**) in the toolbar.
3. Paste the new secret into **Client secret** and click **Save**.

Only the secret changes. The verified domain and the members admins allowed stay as they are.

## Delete a provider

The domain and the issuer of a provider can't be changed. To change either, delete the provider and add it again.

1. Open the provider on the [**Single sign-on**](/admin/sso) page.
2. In the **Danger zone**, click **Delete provider**.
3. Read the confirmation and click **Delete**.

Members on the domain keep their accounts, and their app passwords keep working. Anyone signed in through the provider is signed out. Addresses on the domain still belong to members, so nobody on it can be a guest. An account without a password, such as one made at its first SSO sign-in, can't sign in to the web until an admin [resets its password](/support/admin/manage-members#reset-a-members-password).

If you add the provider again, its redirect address stays the same, but you verify the domain again with a new TXT record, and admins allow existing members again.
