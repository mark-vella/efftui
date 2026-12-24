import * as Array from "effect/Array"
import * as HashMap from "effect/HashMap"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const base = 1_790_000_000_000_000_000

const at = (offset: number) => `${base + offset * 1000}`

const CalibrationRecord = Schema.Struct({
  _tag: Schema.tag("Record"),
  id: Schema.String,
  group: Schema.String,
  name: Schema.String,
  flag: Schema.Boolean,
  attributes: Schema.ReadonlyMap(Schema.String, Schema.Any),
  status: Schema.Union([
    Schema.Struct({ _tag: Schema.tag("Open"), at: Schema.BigInt }),
    Schema.Struct({ _tag: Schema.tag("Closed"), at: Schema.BigInt, until: Schema.BigInt }),
  ]),
  owner: Schema.Option(
    Schema.Struct({
      id: Schema.String,
      group: Schema.String,
      name: Schema.String,
      owner: Schema.Option(Schema.Struct({ id: Schema.String, name: Schema.String })),
    }),
  ),
})

const decodeCalibration = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.toCodecJson(CalibrationRecord)))

const calibrationJson = (group: number, member: number, status: string) =>
  `{"_tag":"Record","id":"m-${group}-${member}","group":"g-${group}","name":"member","flag":true,"attributes":[["member.index",${member}]],"status":${status},"owner":{"_tag":"Some","value":{"id":"g-${group}","group":"top","name":"group","owner":{"_tag":"Some","value":{"id":"top","name":"top"}}}}}`

export const calibrationLines = (members: number): ReadonlyArray<string> =>
  Array.flatMap(Array.range(1, 10), (group) =>
    Array.flatMap(Array.range(1, members), (member) => [
      calibrationJson(group, member, `{"_tag":"Open","at":"${at(member)}"}`),
      calibrationJson(group, member, `{"_tag":"Closed","at":"${at(member)}","until":"${at(member + 1)}"}`),
    ]),
  )

type Entry = { readonly id: string; readonly members: ReadonlyArray<string>; readonly touched: number }

const emptyEntry = (id: string): Entry => ({ id, members: [], touched: 0 })

const entryOf = (entries: HashMap.HashMap<string, Entry>, id: string) =>
  Option.getOrElse(HashMap.get(entries, id), () => emptyEntry(id))

const calibrationStep = (entries: HashMap.HashMap<string, Entry>, line: string) => {
  const record = decodeCalibration(line)
  const known = HashMap.has(entries, record.id)
  const own = HashMap.set(entries, record.id, { ...entryOf(entries, record.id), touched: known ? 1 : 0 })
  const group = entryOf(own, record.group)
  const members = known ? group.members : Array.take(Array.prepend(group.members, record.id), 1000)
  const grouped = HashMap.set(own, record.group, { ...group, members, touched: group.touched + 1 })
  const top = entryOf(grouped, "top")

  return HashMap.set(grouped, "top", { ...top, touched: top.touched + 1 })
}

export const calibrate = (lines: ReadonlyArray<string>) =>
  Array.reduce(lines, HashMap.empty<string, Entry>(), calibrationStep)

const CalibrationBody = Schema.toCodecJson(Schema.HashMap(Schema.String, CalibrationRecord))

export const decodeBulk = Schema.decodeUnknownSync(Schema.fromJsonString(CalibrationBody))

export const encodeBulk = Schema.encodeSync(CalibrationBody)

export const calibrationBody = (members: number) =>
  `[${Array.join(
    Array.flatMap(Array.range(1, 10), (group) =>
      Array.map(
        Array.range(1, members),
        (member) =>
          `["m-${group}-${member}",${calibrationJson(group, member, `{"_tag":"Closed","at":"${at(member)}","until":"${at(member + 1)}"}`)}]`,
      ),
    ),
    ",",
  )}]`
