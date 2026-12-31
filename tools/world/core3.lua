-- Private development server only. Include once from the screenplay registry.
StudioWorld = ScreenPlay:new { planet = "tatooine" }
registerScreenPlay("StudioWorld", true)

local function read(name)
    local f = io.open("studio-world/" .. name .. ".txt", "r")
    if not f then return "" end
    local value = f:read("*a")
    f:close()
    return value or ""
end

local function removeProps(ids)
    for id in ids:gmatch("%d+") do
        local obj = getSceneObject(id)
        if obj then SceneObject(obj):destroyObjectFromWorld(true) end
    end
end

function StudioWorld:refresh()
    local data = read("objects")
    local head = data:match("^[^\r\n]+")
    local zone = head and head:match("^core3 (%w+) %x+$")
    if zone ~= self.planet or not isZoneEnabled(zone) then return end
    if readStringData("StudioWorld:head") ~= head then
        local spawned = {}
        for line in data:gmatch("[^\r\n]+") do
            if line ~= head then
                local row = {}
                for v in line:gmatch("%S+") do table.insert(row, v) end
                local obj = spawnSceneObject(zone, row[3], tonumber(row[4]), tonumber(row[5]),
                    tonumber(row[6]), 0, tonumber(row[7]), tonumber(row[8]), tonumber(row[9]), tonumber(row[10]))
                if not obj then removeProps(table.concat(spawned, " ")); return end
                table.insert(spawned, SceneObject(obj):getObjectIDString())
            end
        end
        removeProps(readStringData("StudioWorld:ids") or "")
        writeStringData("StudioWorld:ids", table.concat(spawned, " "))
        writeStringData("StudioWorld:head", head)
    end
    local request = read("request")
    if request:sub(1,#head+1) == head .. " " and request ~= read("receipt") then
        local f = assert(io.open("studio-world/receipt.txt", "w"))
        f:write(request)
        f:close()
    end
end

function StudioWorld:tick()
    createEvent(1000, "StudioWorld", "tick", nil, "")
    local ok, err = pcall(self.refresh, self)
    if not ok then print("StudioWorld: " .. tostring(err)) end
    return 0
end

function StudioWorld:start()
    self:tick()
end
