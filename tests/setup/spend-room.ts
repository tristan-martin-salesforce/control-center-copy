/**
 * The spend governor lets a run pass its hold by a room (max($0.25, 20%)) before it asks. Most spend tests work in
 * cents against holds of cents, so they run with no room: a hold asks the moment it is passed. The tests of the room
 * itself (tests/llm/spend/overrun-room.test.ts) stub the two variables back.
 */
process.env.CC_SPEND_OVERRUN_FLOOR_USD = '0';
process.env.CC_SPEND_OVERRUN_FRACTION = '0';
