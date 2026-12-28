-- Tyra Roblox Activity Tracker
-- Place this Script in ServerScriptService.
-- Set the API_URL to your HTTPS Tyra endpoint before publishing.

local Players = game:GetService("Players")
local HttpService = game:GetService("HttpService")

local API_URL = "https://YOUR-HTTPS-HOST/api/roblox/activity"
local GAME_KEY = HttpService:GetSecret("TYRA_GAME_KEY")
local HEARTBEAT_SECONDS = 60

local active = {}

local function request(action, userId, seconds)
	local body = {
		action = action,
		robloxUserId = tostring(userId),
		placeId = tostring(game.PlaceId),
	}
	if seconds then
		body.seconds = seconds
	end

	local ok, response = pcall(function()
		return HttpService:RequestAsync({
			Url = API_URL,
			Method = "POST",
			Headers = {
				["x-api-key"] = GAME_KEY,
				["Content-Type"] = "application/json",
			},
			Body = HttpService:JSONEncode(body),
		})
	end)

	if not ok then
		warn("[Tyra] Request failed:", response)
		return nil
	end

	if not response.Success then
		warn("[Tyra] API returned", response.StatusCode, response.Body)
		return nil
	end

	local decodedOk, data = pcall(function()
		return HttpService:JSONDecode(response.Body)
	end)
	if not decodedOk then
		warn("[Tyra] Invalid API response.")
		return nil
	end

	return data
end

local function startTracking(player)
	local result = request("check", player.UserId)
	if not result or result.eligible ~= true or player.Parent ~= Players then
		return
	end

	active[player.UserId] = {
		player = player,
		lastTick = os.clock(),
	}
	print("[Tyra] Tracking staff member:", player.Name)

	task.spawn(function()
		while active[player.UserId] and player.Parent == Players do
			task.wait(HEARTBEAT_SECONDS)
			local session = active[player.UserId]
			if not session or player.Parent ~= Players then
				break
			end

			local elapsed = math.clamp(math.floor(os.clock() - session.lastTick), 1, 90)
			local saved = request("heartbeat", player.UserId, elapsed)
			if saved and saved.eligible then
				session.lastTick = os.clock()
			else
				active[player.UserId] = nil
				break
			end
		end
	end)
end

Players.PlayerAdded:Connect(startTracking)

Players.PlayerRemoving:Connect(function(player)
	local session = active[player.UserId]
	active[player.UserId] = nil
	if session then
		local elapsed = math.floor(os.clock() - session.lastTick)
		if elapsed > 0 then
			request("heartbeat", player.UserId, math.clamp(elapsed, 1, 90))
		end
	end
end)

for _, player in ipairs(Players:GetPlayers()) do
	task.spawn(startTracking, player)
end
