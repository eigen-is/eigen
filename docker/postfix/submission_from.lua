-- What a signed-in mail app may put in From, the sender people see. Postfix holds only the envelope sender to the login,
-- so without this a member could write as a colleague and OpenDKIM would sign that as genuine. It signs a login's mail
-- only when From is plainly the address Postfix let it send from, and refuses one that is plainly a colleague.
-- Mail readers take any other shape apart differently, so that goes out unsigned: an odd but honest mail still
-- arrives, and a trick gets no signature.

-- OpenDKIM runs this twice a message: as SetupPolicyScript, which alone can withhold the signature, and as
-- FinalPolicyScript, which alone can word a refusal. It also runs it at its start, where a call answers its own name.
local login = odkim.get_mtasymbol(ctx, "{auth_authen}")
if type(login) ~= "string" or not login:find("@", 1, true) then return nil end

-- OpenDKIM never signs for another domain, such as on a message someone redirects.
local sender = login:lower()
if odkim.get_fromdomain(ctx) ~= sender:match("[^@]*$") then return nil end

-- Postfix let this login send from the envelope sender it checked, such as a team's alias, so From must be that.
-- `{mail_addr}`, not get_envfrom, which is what the app typed; `<>` skips Postfix's check, so it keeps the login.
local envelope = odkim.get_mtasymbol(ctx, "{mail_addr}")
if type(envelope) == "string" and envelope ~= "" then sender = envelope:lower() end

-- The one address in From, when no reader can see another: only a quoted name before it may hold a second "@", or the
-- sender's own address, which old tools write there bare. An escaped quote ends no name, so it becomes a lone backslash.
local own = sender:gsub("%p", "%%%0")
local from = odkim.get_header(ctx, "From", 0):lower():gsub("[\r\n]*[ \t]+", " "):gsub('\\["\\]', "\\")
from = from:gsub('%([^%c\\()"@]*%)', " "):gsub("^( *'?)" .. own .. "(.*<)", "%1%2")
local ADDRESS = "([^%c\128-\255\\ \"'<>()%[%]@,;:]+@[^%c\\ \"'<>()%[%]@,;:]+)"
local shown = from:match('^ *"[^%c"]*" *< *' .. ADDRESS .. " *> *$")
    or from:match('^[^%c\\"<>()@,;:]*< *' .. ADDRESS .. " *> *$")
    or from:match("^ *" .. ADDRESS .. " *$")
if odkim.get_header(ctx, "From", 1) then shown = nil end

if not shown then
    odkim.set_result(ctx, SMFIS_ACCEPT)
elseif shown ~= sender and odkim.set_reply then
    odkim.set_reply(ctx, "550", "5.7.1", "From must be " .. sender .. ", the address you send from")
    odkim.set_result(ctx, SMFIS_REJECT)
end
