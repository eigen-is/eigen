-- OpenDKIM's FinalPolicyScript: a signed-in mail app may put no address on the mail domain in From but the one it sends
-- as. Postfix holds only the envelope sender to the login, so without this a member could write as a colleague, and
-- OpenDKIM would sign that as genuine. Mail without a login passes at the first test: the API's and other servers'.
-- An address on another domain passes too, as on a redirected message, since OpenDKIM never signs for it.

-- OpenDKIM also runs this once at its start, without a message, and every call then answers its own name.
local login = odkim.get_mtasymbol(ctx, "{auth_authen}")
if type(login) ~= "string" or not login:find("@", 1, true) then return nil end

-- A login names one mailbox on the mail domain, by the one address it sends from.
local sender = login:lower()
local at_domain = sender:match("@[^@]*$")

local function refuse()
    odkim.set_reply(ctx, "550", "5.7.1", "From must be " .. sender .. ", the address you send as")
    odkim.set_result(ctx, SMFIS_REJECT)
end

-- Every From line counts, since a second one is against the rules and readers differ on which they show. A backslash goes,
-- with the quote or backslash it escapes, so a quote that is left opens or closes a name.
local from, lines = "", 0
while true do
    local line = odkim.get_header(ctx, "From", lines)
    if not line then break end
    from, lines = from .. line:lower():gsub("[\t\r\n]+", " "):gsub('\\["\\]?', "") .. ",", lines + 1
end

-- A From as mail apps write it: addresses with a comma between them, each bare, with a name before it or with one in
-- brackets after it. Every reader agrees on those, and a quoted name may hold anything, another address too.
local ADDRESS = "([^%c\128-\255 \"<>()%[%]@,;:]+@[%w.-]+)"
local FORMS = {
    '^ *"[^%c"<>]*" *<' .. ADDRESS .. "> *,()",
    '^[^%c"<>@,;:]*<' .. ADDRESS .. "> *,()",
    "^ *" .. ADDRESS .. " *,()",
    "^ *" .. ADDRESS .. ' *%([^%c"<>()@]*%) *,()',
}
local at = 1
while at <= #from do
    local address, after
    for _, form in ipairs(FORMS) do
        address, after = from:match(form, at)
        if address then break end
    end
    if not address then break end
    if address ~= sender and address:gsub("%.$", ""):sub(-#at_domain) == at_domain then return refuse() end
    at = after
end
if at > #from then return nil end

-- Anything else, and readers differ: one drops a space, a quote or a comment where another stops. None adds a character
-- to an address, so without the mail domain's own, in order and after an "@", none can show one on it. The sender's own
-- address doesn't count, nor does it bare as the name before it, as old tools write it.
local own = sender:gsub("%p", "%%%0")
local rest, found = from:gsub("<" .. own .. ">", ""):gsub("^ *'?" .. own .. "'? *,", ""), 0
for char in at_domain:gmatch(".") do
    found = rest:find(char, found + 1, true)
    if not found then return nil end
end
return refuse()
