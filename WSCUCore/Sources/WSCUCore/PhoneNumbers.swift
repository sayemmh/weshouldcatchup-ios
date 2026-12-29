import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

/// Turns the many ways people write a phone number into one form (E.164, "+14045550142").
public enum PhoneNumbers {
    public static func normalize(_ raw: String, region: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        // Drop extensions: "555 0142 ext. 9", "555 0142 x9", "555 0142;9"
        var main = trimmed.lowercased().split(whereSeparator: { "ex;,#".contains($0) }).first.map(String.init) ?? ""
        // "+44 (0)7700": the zero is only for dialling inside the country.
        if main.contains("+") { main = main.replacingOccurrences(of: "(0)", with: "") }
        let digits = String(main.compactMap { $0.wholeNumberValue }.map(String.init).joined())
        guard !digits.isEmpty else { return nil }

        let international: String
        if main.contains("+") {
            international = digits
        } else if digits.hasPrefix("00"), region != "US", region != "CA" {
            international = String(digits.dropFirst(2))
        } else if digits.hasPrefix("011"), callingCode(for: region) == "1" {
            international = String(digits.dropFirst(3))
        } else {
            guard let code = callingCode(for: region) else { return nil }
            if code == "1" {
                if digits.count == 11, digits.hasPrefix("1") { international = digits }
                else if digits.count == 10 { international = "1" + digits }
                else { return nil }
            } else {
                international = code + withoutTrunkPrefix(digits, region: region)
            }
        }
        guard (8...15).contains(international.count), !international.hasPrefix("0") else { return nil }
        if international.hasPrefix("1"), international.count != 11 { return nil }
        return "+" + international
    }

    private static func withoutTrunkPrefix(_ digits: String, region: String) -> String {
        switch region {
        case "IT", "SM", "VA": digits  // Italy keeps its leading zero abroad.
        case "RU", "KZ", "BY": digits.count == 11 && digits.hasPrefix("8") ? String(digits.dropFirst()) : digits
        case "HU": digits.hasPrefix("06") ? String(digits.dropFirst(2)) : digits
        default: digits.hasPrefix("0") ? String(digits.dropFirst()) : digits
        }
    }

    public static func callingCode(for region: String) -> String? { callingCodes[region.uppercased()] }

    public static var regions: [String] { callingCodes.keys.sorted() }

    /// Tidies what's in the phone field, as it's typed, pasted or filled in. Safe to run on its own
    /// result. Only for looks: `normalize` reads either form.
    public static func display(_ typed: String, region: String) -> String {
        let kept = typed.filter(\.isNumber)
        // A number that brings its own country is left alone, unless it's the country already shown.
        var isInternational = typed.contains("+")
        guard callingCode(for: region) == "1" else { return (isInternational ? "+" : "") + kept.prefix(15) }
        var numbers = Array(kept)
        if isInternational, numbers.count == 11, numbers[0] == "1" { isInternational = false }
        if isInternational { return "+" + kept.prefix(15) }
        if numbers.count == 11, numbers[0] == "1" { numbers.removeFirst() }
        numbers = Array(numbers.prefix(10))
        switch numbers.count {
        case 0: return ""
        case 1...3: return String(numbers)
        case 4...6: return "(\(String(numbers[0..<3]))) \(String(numbers[3...]))"
        default: return "(\(String(numbers[0..<3]))) \(String(numbers[3..<6]))-\(String(numbers[6...]))"
        }
    }

    #if canImport(CryptoKit)
    /// Contacts never leave the phone as numbers, only as this.
    public static func hash(_ e164: String) -> String {
        SHA256.hash(data: Data(e164.utf8)).map { String(format: "%02x", $0) }.joined()
    }
    #endif

    private static let callingCodes: [String: String] = [
        "AD": "376", "AE": "971", "AF": "93", "AG": "1", "AI": "1", "AL": "355", "AM": "374", "AO": "244", "AR": "54",
        "AS": "1", "AT": "43", "AU": "61", "AW": "297", "AZ": "994", "BA": "387", "BB": "1", "BD": "880", "BE": "32",
        "BF": "226", "BG": "359", "BH": "973", "BI": "257", "BJ": "229", "BM": "1", "BN": "673", "BO": "591", "BR": "55",
        "BS": "1", "BT": "975", "BW": "267", "BY": "375", "BZ": "501", "CA": "1", "CD": "243", "CF": "236", "CG": "242",
        "CH": "41", "CI": "225", "CL": "56", "CM": "237", "CN": "86", "CO": "57", "CR": "506", "CV": "238", "CY": "357",
        "CZ": "420", "DE": "49", "DJ": "253", "DK": "45", "DM": "1", "DO": "1", "DZ": "213", "EC": "593", "EE": "372",
        "EG": "20", "ES": "34", "ET": "251", "FI": "358", "FJ": "679", "FR": "33", "GA": "241", "GB": "44", "GD": "1",
        "GE": "995", "GF": "594", "GG": "44", "GH": "233", "GI": "350", "GL": "299", "GM": "220", "GN": "224", "GP": "590",
        "GQ": "240", "GR": "30", "GT": "502", "GU": "1", "GW": "245", "GY": "592", "HK": "852", "HN": "504", "HR": "385",
        "HT": "509", "HU": "36", "ID": "62", "IE": "353", "IL": "972", "IM": "44", "IN": "91", "IQ": "964", "IS": "354",
        "IT": "39", "JE": "44", "JM": "1", "JO": "962", "JP": "81", "KE": "254", "KG": "996", "KH": "855", "KM": "269",
        "KN": "1", "KR": "82", "KW": "965", "KY": "1", "KZ": "7", "LA": "856", "LB": "961", "LC": "1", "LI": "423",
        "LK": "94", "LR": "231", "LS": "266", "LT": "370", "LU": "352", "LV": "371", "LY": "218", "MA": "212", "MC": "377",
        "MD": "373", "ME": "382", "MG": "261", "MK": "389", "ML": "223", "MM": "95", "MN": "976", "MO": "853", "MQ": "596",
        "MR": "222", "MS": "1", "MT": "356", "MU": "230", "MV": "960", "MW": "265", "MX": "52", "MY": "60", "MZ": "258",
        "NA": "264", "NC": "687", "NE": "227", "NG": "234", "NI": "505", "NL": "31", "NO": "47", "NP": "977", "NZ": "64",
        "OM": "968", "PA": "507", "PE": "51", "PF": "689", "PG": "675", "PH": "63", "PK": "92", "PL": "48", "PR": "1",
        "PS": "970", "PT": "351", "PY": "595", "QA": "974", "RE": "262", "RO": "40", "RS": "381", "RU": "7", "RW": "250",
        "SA": "966", "SB": "677", "SC": "248", "SE": "46", "SG": "65", "SI": "386", "SK": "421", "SL": "232", "SM": "378",
        "SN": "221", "SO": "252", "SR": "597", "ST": "239", "SV": "503", "SZ": "268", "TC": "1", "TD": "235", "TG": "228",
        "TH": "66", "TJ": "992", "TL": "670", "TM": "993", "TN": "216", "TO": "676", "TR": "90", "TT": "1", "TW": "886",
        "TZ": "255", "UA": "380", "UG": "256", "US": "1", "UY": "598", "UZ": "998", "VC": "1", "VE": "58", "VG": "1",
        "VI": "1", "VN": "84", "VU": "678", "WS": "685", "YE": "967", "YT": "262", "ZA": "27", "ZM": "260", "ZW": "263",
    ]
}

/// A person from the phone's contacts, reduced to what matching needs.
public struct PhoneContact: Hashable, Sendable {
    public var name: String
    public var numbers: [String]

    public init(name: String, numbers: [String]) {
        self.name = name
        self.numbers = numbers
    }
}

/// A contact who is already here, under the name I know them by.
public struct KnownPerson: Hashable, Sendable, Identifiable {
    public var userId: String
    public var name: String
    public var id: String { userId }

    public init(userId: String, name: String) {
        self.userId = userId
        self.name = name
    }
}

public enum ContactMatching {
    public static let batchSize = 1000

    /// Hash to contact name, for every number that can be read.
    public static func index(_ contacts: [PhoneContact], region: String, hash: (String) -> String) -> [String: String] {
        var names: [String: String] = [:]
        for contact in contacts {
            for number in contact.numbers {
                guard let e164 = PhoneNumbers.normalize(number, region: region) else { continue }
                let key = hash(e164)
                if names[key] == nil { names[key] = contact.name }
            }
        }
        return names
    }

    public static func people(from matches: [ContactMatch], names: [String: String], excluding known: Set<String>) -> [KnownPerson] {
        var seen = known
        return matches.compactMap { match in
            guard seen.insert(match.userId).inserted else { return nil }
            let contactName = names[match.hash] ?? ""
            return KnownPerson(userId: match.userId, name: contactName.isEmpty ? match.name : contactName)
        }
        .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }
}
