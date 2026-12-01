// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

/// @title MilestoneVault - เงินทุนถูกพักไว้ในสัญญา และจ่ายออกตามระยะงานที่ผู้สนับสนุนอนุมัติ
contract MilestoneVault {
    uint8 public constant MAX_ROUNDS = 2;          // ส่งหลักฐานได้ 2 รอบต่อระยะ (ครั้งแรก + แก้ไข 1 ครั้ง)
    uint16 private constant FULL_SHARE = 10_000;   // 100.00% ในหน่วย basis points

    enum Status { Funding, Expired, InProgress, Failed, Completed }
    enum Kind { Deposit, Release, Refund }

    struct ProjectInput {
        string title;
        string summary;
        uint8 category;        // 0 IoT, 1 AI, 2 สังคม, 3 อื่น ๆ
        uint128 goal;
        uint32 fundingSeconds;
        uint32 submitSeconds;
        uint32 voteSeconds;
    }

    struct MilestoneInput {
        string title;
        string deliverable;
        uint16 shareBps;
    }

    struct Project {
        address creator;
        uint8 category;
        uint8 current;          // ระยะงานที่กำลังดำเนินการ (เริ่มจาก 0)
        uint32 backers;
        uint32 submitSeconds;
        uint32 voteSeconds;
        uint64 fundingEnd;
        uint64 submitDeadline;  // กำหนดส่งหลักฐานรอบแรกของระยะปัจจุบัน
        uint128 goal;
        uint128 raised;
        uint128 released;
        uint128 refunded;
        string title;
        string summary;
    }

    struct Milestone {
        string title;
        string deliverable;
        uint16 shareBps;
        uint128 amount;
        uint64 paidAt;
    }

    struct Submission {
        string evidence;
        uint64 submittedAt;
        uint64 voteEnd;         // ถูกปรับเป็นเวลาปัจจุบันเมื่อผลโหวตตัดสินก่อนกำหนด
        uint128 yes;
        uint128 no;
    }

    struct Entry {
        Kind kind;
        uint8 milestone;
        address account;
        uint128 amount;
        uint128 balanceAfter;   // เงินคงเหลือของโครงการในสัญญาหลังรายการนี้
        uint64 time;
    }

    uint256 public projectCount;
    mapping(uint256 => Project) private projects;
    mapping(uint256 => Milestone[]) private plans;
    mapping(uint256 => mapping(uint256 => Submission[])) private submissions;
    mapping(uint256 => Entry[]) private ledgers;
    mapping(uint256 => mapping(address => uint128)) public contributionOf;
    mapping(uint256 => mapping(address => bool)) public hasRefunded;
    mapping(uint256 => mapping(uint256 => mapping(uint256 => mapping(address => bool)))) public hasVoted;
    bool private locked;

    event ProjectCreated(uint256 indexed id, address indexed creator, uint128 goal);
    event Contributed(uint256 indexed id, address indexed backer, uint128 amount);
    event EvidenceSubmitted(uint256 indexed id, uint8 milestone, uint8 round, string evidence);
    event Voted(uint256 indexed id, uint8 milestone, uint8 round, address indexed backer, bool support, uint128 weight);
    event RoundRejected(uint256 indexed id, uint8 milestone, uint8 round);
    event FundsReleased(uint256 indexed id, uint8 milestone, uint128 amount);
    event Refunded(uint256 indexed id, address indexed backer, uint128 amount);

    error UnknownProject();
    error InvalidInput(string field);
    error WrongStatus();
    error NotCreator();
    error CreatorNotAllowed();
    error ExceedsRemaining();
    error VotingOpen();
    error VotingClosed();
    error StaleRound();
    error NoVotingPower();
    error AlreadyVoted();
    error NothingToRefund();
    error TransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (locked) revert Reentrancy();
        locked = true;
        _;
        locked = false;
    }

    // ---------- 1. สร้างโครงการ ----------
    function createProject(ProjectInput calldata input, MilestoneInput[] calldata steps)
        external returns (uint256 id)
    {
        _checkText(input.title, 160, "title");
        _checkText(input.summary, 1600, "summary");
        if (input.category > 3) revert InvalidInput("category");
        if (input.goal == 0) revert InvalidInput("goal");
        _checkDuration(input.fundingSeconds);
        _checkDuration(input.submitSeconds);
        _checkDuration(input.voteSeconds);
        if (steps.length == 0 || steps.length > 8) revert InvalidInput("milestones");

        id = ++projectCount;
        Project storage p = projects[id];
        p.creator = msg.sender;
        p.category = input.category;
        p.submitSeconds = input.submitSeconds;
        p.voteSeconds = input.voteSeconds;
        p.fundingEnd = uint64(block.timestamp) + input.fundingSeconds;
        p.goal = input.goal;
        p.title = input.title;
        p.summary = input.summary;

        uint256 totalShare;
        uint128 allocated;
        for (uint256 i; i < steps.length; ++i) {
            MilestoneInput calldata s = steps[i];
            _checkText(s.title, 240, "milestone title");
            _checkText(s.deliverable, 1200, "deliverable");
            totalShare += s.shareBps;
            if (s.shareBps == 0 || totalShare > FULL_SHARE) revert InvalidInput("share");
            // ระยะสุดท้ายรับเศษจากการปัด ทำให้ผลรวมงบเท่ากับเป้าหมายพอดี
            uint128 amount = i == steps.length - 1
                ? input.goal - allocated
                : uint128(uint256(input.goal) * s.shareBps / FULL_SHARE);
            if (amount == 0) revert InvalidInput("amount");
            allocated += amount;
            plans[id].push(Milestone(s.title, s.deliverable, s.shareBps, amount, 0));
        }
        if (totalShare != FULL_SHARE) revert InvalidInput("share total");
        emit ProjectCreated(id, msg.sender, input.goal);
    }

    // ---------- 2. สนับสนุนเงินทุน ----------
    function contribute(uint256 id) external payable {
        Project storage p = _project(id);
        if (statusOf(id) != Status.Funding) revert WrongStatus();
        if (msg.sender == p.creator) revert CreatorNotAllowed();
        if (msg.value == 0) revert InvalidInput("value");
        if (msg.value > p.goal - p.raised) revert ExceedsRemaining();

        uint128 amount = uint128(msg.value);
        if (contributionOf[id][msg.sender] == 0) p.backers += 1;
        contributionOf[id][msg.sender] += amount;
        p.raised += amount;
        if (p.raised == p.goal) p.submitDeadline = uint64(block.timestamp) + p.submitSeconds;

        _record(id, Kind.Deposit, 0, msg.sender, amount);
        emit Contributed(id, msg.sender, amount);
    }

    // ---------- 4. ส่งหลักฐานขอเบิกเงิน ----------
    function submitEvidence(uint256 id, string calldata evidence) external {
        Project storage p = _project(id);
        if (msg.sender != p.creator) revert NotCreator();
        if (statusOf(id) != Status.InProgress) revert WrongStatus();
        _checkText(evidence, 1200, "evidence");

        Submission[] storage rounds = submissions[id][p.current];
        if (rounds.length != 0 && block.timestamp < rounds[rounds.length - 1].voteEnd) revert VotingOpen();

        rounds.push(Submission(
            evidence, uint64(block.timestamp), uint64(block.timestamp) + p.voteSeconds, 0, 0
        ));
        emit EvidenceSubmitted(id, p.current, uint8(rounds.length), evidence);
    }

    // ---------- 5. โหวต และจ่ายเงินอัตโนมัติเมื่อผ่าน ----------
    /// @param milestone และ round ต้องตรงกับรอบปัจจุบัน ป้องกันเสียงไปลงผิดรอบหากธุรกรรมยืนยันช้า
    function vote(uint256 id, uint8 milestone, uint8 round, bool support) external nonReentrant {
        Project storage p = _project(id);
        if (statusOf(id) != Status.InProgress) revert WrongStatus();
        Submission[] storage rounds = submissions[id][p.current];
        if (milestone != p.current || round != rounds.length) revert StaleRound();
        if (round == 0) revert VotingClosed();
        Submission storage s = rounds[round - 1];
        if (block.timestamp >= s.voteEnd) revert VotingClosed();

        uint128 weight = contributionOf[id][msg.sender];
        if (weight == 0) revert NoVotingPower();
        if (hasVoted[id][milestone][round][msg.sender]) revert AlreadyVoted();
        hasVoted[id][milestone][round][msg.sender] = true;

        if (support) s.yes += weight;
        else s.no += weight;
        emit Voted(id, milestone, round, msg.sender, support, weight);

        if (s.yes > p.raised / 2) {
            s.voteEnd = uint64(block.timestamp);
            _release(id, p);
        } else if (s.no > p.raised / 2) {
            s.voteEnd = uint64(block.timestamp);
            emit RoundRejected(id, milestone, round);
        }
    }

    // ---------- 6. คืนเงิน ----------
    function claimRefund(uint256 id) external nonReentrant {
        Project storage p = _project(id);
        uint128 amount = refundableOf(id, msg.sender);
        if (amount == 0) revert NothingToRefund();
        hasRefunded[id][msg.sender] = true;
        p.refunded += amount;
        _record(id, Kind.Refund, p.current, msg.sender, amount);
        emit Refunded(id, msg.sender, amount);
        _send(msg.sender, amount);
    }

    /// @notice ยอดที่ขอคืนได้ = เงินที่ยังไม่ได้จ่าย x สัดส่วนที่ผู้สนับสนุนลงเงิน
    /// กรณีระดมทุนไม่ถึงเป้า released = 0 จึงได้คืนเต็มจำนวน (เศษจากการปัดระดับ wei ค้างในสัญญา)
    function refundableOf(uint256 id, address backer) public view returns (uint128) {
        Status current = statusOf(id);
        if (current != Status.Expired && current != Status.Failed) return 0;
        if (hasRefunded[id][backer]) return 0;
        Project storage p = projects[id];
        if (p.raised == 0) return 0;
        return uint128(uint256(p.raised - p.released) * contributionOf[id][backer] / p.raised);
    }

    /// @notice สถานะคำนวณจากเวลาจริง ไม่ต้องมีใครส่งธุรกรรมมา "ปิดโครงการ" ก่อนคืนเงิน
    function statusOf(uint256 id) public view returns (Status) {
        Project storage p = _project(id);
        if (p.current == plans[id].length) return Status.Completed;
        if (p.raised < p.goal) {
            return block.timestamp < p.fundingEnd ? Status.Funding : Status.Expired;
        }
        Submission[] storage rounds = submissions[id][p.current];
        if (rounds.length == 0) {
            return block.timestamp < p.submitDeadline ? Status.InProgress : Status.Failed;
        }
        uint256 voteEnd = rounds[rounds.length - 1].voteEnd;
        if (block.timestamp < voteEnd) return Status.InProgress;
        if (rounds.length < MAX_ROUNDS && block.timestamp < voteEnd + p.submitSeconds) {
            return Status.InProgress;   // ยังอยู่ในช่วงส่งหลักฐานแก้ไข
        }
        return Status.Failed;
    }

    // ---------- 3 และ 7. อ่านข้อมูลสำหรับ Dashboard ----------
    function getProject(uint256 id) external view returns (Project memory) {
        return _project(id);
    }

    function getMilestones(uint256 id) external view returns (Milestone[] memory) {
        _project(id);
        return plans[id];
    }

    function getSubmissions(uint256 id, uint256 milestone) external view returns (Submission[] memory) {
        _project(id);
        return submissions[id][milestone];
    }

    function getLedger(uint256 id, uint256 offset, uint256 limit) external view returns (Entry[] memory page) {
        _project(id);
        Entry[] storage all = ledgers[id];
        if (offset >= all.length) return new Entry[](0);
        uint256 size = all.length - offset;
        if (limit < size) size = limit;
        page = new Entry[](size);
        for (uint256 i; i < size; ++i) page[i] = all[offset + i];
    }

    function ledgerLength(uint256 id) external view returns (uint256) {
        return ledgers[id].length;
    }

    // ---------- ภายใน ----------
    function _release(uint256 id, Project storage p) private {
        uint8 index = p.current;
        Milestone storage m = plans[id][index];
        m.paidAt = uint64(block.timestamp);
        p.released += m.amount;
        p.current = index + 1;
        if (p.current < plans[id].length) p.submitDeadline = uint64(block.timestamp) + p.submitSeconds;
        _record(id, Kind.Release, index, p.creator, m.amount);
        emit FundsReleased(id, index, m.amount);
        _send(p.creator, m.amount);
    }

    function _record(uint256 id, Kind kind, uint8 milestone, address account, uint128 amount) private {
        Project storage p = projects[id];
        ledgers[id].push(Entry(
            kind, milestone, account, amount, p.raised - p.released - p.refunded, uint64(block.timestamp)
        ));
    }

    function _send(address to, uint256 amount) private {
        (bool ok, ) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function _project(uint256 id) private view returns (Project storage p) {
        p = projects[id];
        if (p.creator == address(0)) revert UnknownProject();
    }

    function _checkText(string calldata text, uint256 maxBytes, string memory field) private pure {
        if (bytes(text).length == 0 || bytes(text).length > maxBytes) revert InvalidInput(field);
    }

    function _checkDuration(uint256 secs) private pure {
        if (secs < 60 || secs > 365 days) revert InvalidInput("duration");
    }
}
